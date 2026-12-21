/**
 * gasBase core: Drive-backed JSON store, projects, keys, HMAC sessions.
 * Storage layout: gasBase/projects.json + gasBase/p_<id>/{db,files,auth,events}
 */

var ROOT = 'gasBase';

/* ---------------- cache (CacheService) ---------------- */
/* Drive lookups cost 1-3 s each. Folder/file ids and small JSON bodies are
   cached so repeated calls in a session skip the round trip. */

var CACHE_TTL = 300;     /* data files: every write refreshes the entry, so a longer TTL only spares Drive reads */
var CACHE_TTL_ID = 900;  /* folder / file ids */

function cache_() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }

/* CacheService caps a value at ~100 KB, so large payloads used to be silently
   skipped and re-read from Drive on every request. Split them across numbered
   keys; the '#n' marker says how many chunks to reassemble. */
var CACHE_CHUNK = 90000;

function cacheGet_(key) {
  var c = cache_(); if (!c) return null;
  try {
    var n = c.get(key + '#n');
    if (n) {
      var parts = [];
      for (var i = 0; i < Number(n); i++) {
        var part = c.get(key + '#' + i);
        if (part === null) return null;
        parts.push(part);
      }
      return JSON.parse(parts.join(''));
    }
    var v = c.get(key);
    return v === null ? null : JSON.parse(v);
  } catch (e) { return null; }
}

function cachePut_(key, val, ttl) {
  var c = cache_(); if (!c) return;
  try {
    var s = JSON.stringify(val);
    var t = ttl || CACHE_TTL;
    if (s.length < CACHE_CHUNK) {
      c.put(key, s, t);
      try { c.remove(key + '#n'); } catch (e) { /* no chunks to clear */ }
      return;
    }
    var n = Math.ceil(s.length / CACHE_CHUNK);
    for (var i = 0; i < n; i++) c.put(key + '#' + i, s.substr(i * CACHE_CHUNK, CACHE_CHUNK), t);
    c.put(key + '#n', String(n), t);
    try { c.remove(key); } catch (e) { /* nothing single-keyed */ }
  } catch (e) {}
}

function cacheDrop_(key) { var c = cache_(); if (c) { try { c.remove(key); } catch (e) {} } }

/* ---------------- drive store ---------------- */

/* drive.file only reaches files this app created, and it forbids lookup by
   name, so the store keeps its own id index in UserProperties. */
function idxGet_(key) {
  try { return PropertiesService.getUserProperties().getProperty('mb_id_' + key); } catch (e) { return null; }
}
function idxSet_(key, id) {
  try { PropertiesService.getUserProperties().setProperty('mb_id_' + key, id); } catch (e) {}
}
function idxDel_(key) {
  try { PropertiesService.getUserProperties().deleteProperty('mb_id_' + key); } catch (e) {}
}

/* Drive lookups are the expensive part of every action and one request resolves
   the same folder/file several times. Memoise per execution: the script
   instance is fresh for each request. */
var FOLDER_MEMO_ = {};
var FILE_MEMO_ = {};

function dirIn_(parent, name) {
  var key = 'd:' + parent.getId() + ':' + name;
  if (FOLDER_MEMO_[key]) return FOLDER_MEMO_[key];
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    try {
      var found = DRV.getFolderById(id);
      if (!found.isTrashed()) { cachePut_(key, id, CACHE_TTL_ID); return (FOLDER_MEMO_[key] = found); }
    } catch (e) { /* stale id */ }
    idxDel_(key); cacheDrop_(key);
  }
  /* a lost cache/index entry must not create a second folder with the same
     name: look first, create only when nothing is there */
  var hit = findDir_(parent, name);
  if (hit) { idxSet_(key, hit.getId()); cachePut_(key, hit.getId(), CACHE_TTL_ID); return (FOLDER_MEMO_[key] = hit); }
  var made = parent.createFolder(name);
  idxSet_(key, made.getId()); cachePut_(key, made.getId(), CACHE_TTL_ID);
  return (FOLDER_MEMO_[key] = made);
}

function fileIn_(folder, name, create) {
  var key = 'fid:' + folder.getId() + ':' + name;
  if (FILE_MEMO_[key]) return FILE_MEMO_[key];
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    try {
      var found = DRV.getFileById(id);
      if (!found.isTrashed()) { cachePut_(key, id, CACHE_TTL_ID); return (FILE_MEMO_[key] = found); }
    } catch (e) { /* stale id */ }
    idxDel_(key); cacheDrop_(key); cacheDrop_('j:' + folder.getId() + ':' + name);
  }
  if (!create) return null;
  /* same rule for files: duplicate projects.json copies made reads
     non-deterministic and corrupted the index. Keep the richest copy. */
  var it = folder.getFilesByName(name), best = null, bestSize = -1;
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed()) continue;
    var size = 0;
    try { size = f.getSize(); } catch (e) {}
    if (size > bestSize) { best = f; bestSize = size; }
  }
  if (best) { idxSet_(key, best.getId()); cachePut_(key, best.getId(), CACHE_TTL_ID); return (FILE_MEMO_[key] = best); }
  var made = create();
  idxSet_(key, made.getId()); cachePut_(key, made.getId(), CACHE_TTL_ID);
  return (FILE_MEMO_[key] = made);
}

var VERIFY_TTL = 600;

function root_() {
  var props = props_();
  var id = cacheGet_('root') || idxGet_('root');
  if (id) {
    /* The id used to be re-validated with a Drive round trip on every single
       request, which is a UrlFetchApp call each time. Verify at most once per
       VERIFY_TTL and then work from the id. */
    if (!cacheGet_('root:ok')) {
      try {
        if (DRV.getFolderById(id).isTrashed()) id = null;
      } catch (e) { id = null; }
      if (!id) { idxDel_('root'); cacheDrop_('root'); }
      else cachePut_('root:ok', '1', VERIFY_TTL);
    }
    if (id) {
      if (props.getProperty('ROOT_MERGED')) { cachePut_('root', id, CACHE_TTL_ID); return DRV.fromMeta({ id: id }); }
      return mergeRoots_();
    }
  }
  var best = mergeRoots_();
  if (best) return best;
  var made = DRV.createFolder(ROOT);
  idxSet_('root', made.getId()); cachePut_('root', made.getId(), CACHE_TTL_ID);
  props.setProperty('ROOT_MERGED', '1');
  return made;
}

function findDir_(parent, name) {
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) return f;
  }
  return null;
}

function projectsIn_(folder) {
  try {
    if (!folder.getFilesByName('projects.json').hasNext()) return [];
    return (readJson_(folder, 'projects.json', { projects: [] }).projects) || [];
  } catch (e) { return []; }
}

/* Losing the cached root id used to create a second "gasBase" folder, which
   scattered projects across roots: the console would list a project and then
   fail with "Project not found" because the next call resolved another root.
   Merge every root into the one holding the most projects and pin it. */
function mergeRoots_() {
  var props = props_();
  var roots = [], it = DRV.getFoldersByName(ROOT);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) roots.push(f); }
  if (!roots.length) return null;

  var best = roots[0], bestList = projectsIn_(best);
  for (var i = 1; i < roots.length; i++) {
    var list = projectsIn_(roots[i]);
    if (list.length > bestList.length) { best = roots[i]; bestList = list; }
  }

  var index = {}, merged = bestList.slice(), moved = 0;
  for (var a = 0; a < merged.length; a++) index[merged[a].id] = 1;
  for (var j = 0; j < roots.length; j++) {
    if (roots[j].getId() === best.getId()) continue;
    var other = projectsIn_(roots[j]);
    for (var k = 0; k < other.length; k++) {
      var p = other[k];
      if (index[p.id]) continue;
      var sub = findDir_(roots[j], 'p_' + p.id);
      if (sub) { try { sub.moveTo(best); } catch (e) {} }
      merged.push(p); index[p.id] = 1; moved++;
    }
  }
  if (moved) {
    writeJson_(best, 'projects.json', { projects: merged });
    cacheDrop_('j:' + best.getId() + ':projects.json');
  }
  props.setProperty('ROOT_MERGED', '1');
  idxSet_('root', best.getId());
  cachePut_('root', best.getId(), CACHE_TTL_ID);
  return best;
}

function sub_(parent, name) {
  return dirIn_(parent, name);
}

function projectFolder_(pid) {
  if (!pid) throw new Error('Project not found');
  var key = 'd:' + root_().getId() + ':p_' + pid;
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    if (!cacheGet_(key + ':ok')) {
      try {
        if (DRV.getFolderById(id).isTrashed()) id = null;
      } catch (e) { id = null; }
      if (!id) { idxDel_(key); cacheDrop_(key); }
      else cachePut_(key + ':ok', '1', VERIFY_TTL);
    }
    if (id) { cachePut_(key, id, CACHE_TTL_ID); return DRV.fromMeta({ id: id }); }
  }
  // the id index can be missing for projects created by an older build,
  // so fall back to the folder name before giving up
  var it = root_().getFoldersByName('p_' + pid);
  var found = it.hasNext() ? it.next() : null;
  if (!found) {
    // the storage root may have been re-created; look for the project folder anywhere
    var anywhere = DRV.getFoldersByName('p_' + pid);
    if (anywhere.hasNext()) found = anywhere.next();
  }
  if (!found) found = root_().createFolder('p_' + pid);
  idxSet_(key, found.getId());
  cachePut_(key, found.getId(), CACHE_TTL_ID);
  return found;
}

function jsonFile_(folder, name, def) {
  return fileIn_(folder, name, function () {
    return folder.createFile(name, JSON.stringify(def === undefined ? {} : def), 'application/json');
  });
}

function readJson_(folder, name, def) {
  var key = 'j:' + folder.getId() + ':' + name;
  var pend = PENDING_[key];
  if (pend) return pend.obj;
  var hit = cacheGet_(key);
  if (hit !== null) return hit;
  var f = jsonFile_(folder, name, def);
  var txt = f.getBlob().getDataAsString();
  if (!txt) return def === undefined ? {} : def;
  /* builds before v139 wrote the file name as the body and the body as the
     file name; those files are re-initialised instead of blocking the console */
  if (txt === name) {
    var fresh = def === undefined ? {} : def;
    try { f.setName(name); f.setContent(JSON.stringify(fresh)); } catch (e) { /* read-only */ }
    cachePut_(key, fresh);
    return fresh;
  }
  var val;
  try { val = JSON.parse(txt); }
  catch (err) { throw new Error('Corrupted data file ' + name + ': ' + err.message); }
  cachePut_(key, val);
  return val;
}

/* LockService locks are not reentrant: a write nested inside an already locked
   action used to wait the full timeout and then run unlocked. These helpers
   keep one acquisition per execution. */
var LOCK_HELD_ = false;

function lockAcquire_(ms) {
  if (LOCK_HELD_) return null;
  try {
    var l = LockService.getScriptLock();
    l.waitLock(ms || 15000);
    LOCK_HELD_ = true;
    return l;
  } catch (e) {
    return null;
  }
}

function lockRelease_(l) {
  if (!l) return;
  LOCK_HELD_ = false;
  try { l.releaseLock(); } catch (e) { /* already released */ }
}

/* Writes are buffered for the duration of one execution and flushed once, so
   several writes to the same file cost a single Drive round trip. Readers see
   the buffered value, and flushWrites_ runs from reply_/api even on error. */
var PENDING_ = {};

function writeJson_(folder, name, obj) {
  var key = 'j:' + folder.getId() + ':' + name;
  PENDING_[key] = { folder: folder, name: name, obj: obj };
  cachePut_(key, obj);
  return obj;
}

function flushWrites_() {
  var keys = Object.keys(PENDING_);
  if (!keys.length) return 0;
  var batch = PENDING_;
  PENDING_ = {};
  var lock = lockAcquire_(15000);
  try {
    for (var i = 0; i < keys.length; i++) {
      var w = batch[keys[i]];
      var f = jsonFile_(w.folder, w.name, w.obj);
      try { if (f.getName() !== w.name) f.setName(w.name); } catch (e) { /* rename best effort */ }
      f.setContent(JSON.stringify(w.obj));
    }
  } finally {
    lockRelease_(lock);
  }
  return keys.length;
}

/** Drops a JSON file and every cached handle to it, so it cannot resurrect. */
function jsonDrop_(folder, name) {
  var key = 'fid:' + folder.getId() + ':' + name;
  var id = cacheGet_(key) || idxGet_(key);
  if (id) { try { DRV.getFileById(id).setTrashed(true); } catch (e) { /* already gone */ } }
  idxDel_(key); cacheDrop_(key); cacheDrop_('j:' + folder.getId() + ':' + name);
}

/* ---------------- utils ---------------- */

function uuid_() { return Utilities.getUuid(); }
function now_() { return new Date().toISOString(); }

function key_(prefix) {
  var raw = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  return prefix + '_' + raw.slice(0, 32);
}

function slug_(name) {
  var s = String(name || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) throw new Error('Invalid name');
  return s.slice(0, 48);
}

function props_() { return PropertiesService.getScriptProperties(); }

function secret_() {
  var p = props_();
  var s = p.getProperty('JWT_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('JWT_SECRET', s); }
  return s;
}

/* ---------------- tokens ---------------- */

function b64_(str) {
  return Utilities.base64EncodeWebSafe(str).replace(/=+$/, '');
}

function unb64_(str) {
  var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Utilities.newBlob(Utilities.base64Decode(s)).getDataAsString();
}

function sign_(payload, secret) {
  var body = b64_(JSON.stringify(payload));
  var mac = Utilities.computeHmacSha256Signature(body, secret);
  return body + '.' + Utilities.base64EncodeWebSafe(mac).replace(/=+$/, '');
}

function verify_(token, secret) {
  if (!token || String(token).indexOf('.') < 0) return null;
  var parts = String(token).split('.');
  var body = parts[0], sig = parts[1];
  var mac = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, secret)).replace(/=+$/, '');
  if (mac !== sig) return null;
  var payload = JSON.parse(unb64_(body));
  if (payload.exp && Date.now() > payload.exp) return null;
  return payload;
}

/* ---------------- password hashing ---------------- */

function hashPw_(password, salt, rounds) {
  var value = salt + '|' + password;
  for (var i = 0; i < (rounds || 500); i++) {
    value = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value));
  }
  return value;
}

/* ---------------- auth context ---------------- */

/**
 * Resolves caller identity for a project.
 * Returns { role: 'service'|'anon'|'user'|'dev'|'none', uid?, email?, devId? }
 */
function context_(projectId, payload) {
  var key = payload && (payload.key || payload.apikey || payload.apiKey);
  var token = payload && (payload.token || payload.access_token);

  if (token) {
    var m = verify_(token, secret_());
    var dev = devFromToken_(token);
    if (dev) return { role: 'dev', devId: dev.id, email: dev.email };
    var p = projectId ? projectGet_(projectId) : null;
    if (p) {
      var u = verify_(token, p.serviceKey);
      if (u && (!u.pid || u.pid === p.id)) return { role: 'user', uid: u.uid, email: u.email };
    }
    return { role: 'none' };
  }
  /* The Apps Script console already has a Google session. Trust it only when
     the deployment runs as the caller: on an execute-as-owner deployment the
     active user is the owner for every visitor, so the session proves nothing. */
  var caller = callerEmail_();
  if (caller) {
    var dev = devFind_(platform_(), caller);
    if (dev && dev.status === 'active') return { role: 'dev', devId: dev.id, email: dev.email };
  }
  if (!projectId) return { role: 'none' };
  var proj = projectGet_(projectId);
  if (key && key === proj.serviceKey) return { role: 'service' };
  if (key && key === proj.anonKey) return { role: 'anon' };
  return { role: 'none' };
}

function callerEmail_() {
  var active = '', effective = '';
  try { active = String(Session.getActiveUser().getEmail() || ''); } catch (e) {}
  try { effective = String(Session.getEffectiveUser().getEmail() || ''); } catch (e) {}
  if (!active) return '';
  if (effective && active !== effective) return '';
  return active;
}

/* One email rule. It was copied into Auth.gs, OAuth.gs and twice into
   Platform.gs, so changing it meant finding all four. */
function isEmail_(mail) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(mail || '').trim());
}

/* One spelling per access policy. The same set used to be written as both
   ['service','dev'] and ['dev','service'], which read like two different rules. */
var ROLES_DEV = ['dev'];
var ROLES_SERVICE = ['service'];
var ROLES_DEV_SERVICE = ['dev', 'service'];
var ROLES_DEV_SERVICE_USER = ['dev', 'service', 'user'];
var ROLES_PUBLIC = ['dev', 'service', 'user', 'anon'];

function need_(ctx, levels) {
  if (levels.indexOf(ctx.role) < 0) {
    throw new Error('Forbidden: requires ' + levels.join('/') + ' (got ' + ctx.role + ')');
  }
}
