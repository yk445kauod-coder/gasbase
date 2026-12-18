/**
 * gasBase core: Drive-backed JSON store, projects, keys, HMAC sessions.
 * Storage layout: gasBase/projects.json + gasBase/p_<id>/{db,files,auth,events}
 */

var ROOT = 'gasBase';

/* ---------------- cache (CacheService) ---------------- */
/* Drive lookups cost 1-3 s each. Folder/file ids and small JSON bodies are
   cached so repeated calls in a session skip the round trip. */

var CACHE_TTL = 60;      /* data files */
var CACHE_TTL_ID = 900;  /* folder / file ids */

function cache_() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }

function cacheGet_(key) {
  var c = cache_(); if (!c) return null;
  try { var v = c.get(key); return v === null ? null : JSON.parse(v); } catch (e) { return null; }
}

function cachePut_(key, val, ttl) {
  var c = cache_(); if (!c) return;
  try {
    var s = JSON.stringify(val);
    if (s.length < 95000) c.put(key, s, ttl || CACHE_TTL);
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

function dirIn_(parent, name) {
  var key = 'd:' + parent.getId() + ':' + name;
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    try {
      var found = DRV.getFolderById(id);
      if (!found.isTrashed()) { cachePut_(key, id, CACHE_TTL_ID); return found; }
    } catch (e) { /* stale id */ }
    idxDel_(key); cacheDrop_(key);
  }
  var made = parent.createFolder(name);
  idxSet_(key, made.getId()); cachePut_(key, made.getId(), CACHE_TTL_ID);
  return made;
}

function fileIn_(folder, name, create) {
  var key = 'fid:' + folder.getId() + ':' + name;
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    try {
      var found = DRV.getFileById(id);
      if (!found.isTrashed()) { cachePut_(key, id, CACHE_TTL_ID); return found; }
    } catch (e) { /* stale id */ }
    idxDel_(key); cacheDrop_(key); cacheDrop_('j:' + folder.getId() + ':' + name);
  }
  if (!create) return null;
  var made = create();
  idxSet_(key, made.getId()); cachePut_(key, made.getId(), CACHE_TTL_ID);
  return made;
}

function root_() {
  var id = cacheGet_('root') || idxGet_('root');
  if (id) {
    try {
      var f = DRV.getFolderById(id);
      if (!f.isTrashed()) { cachePut_('root', id, CACHE_TTL_ID); return f; }
    } catch (e) { /* stale id */ }
    idxDel_('root'); cacheDrop_('root');
  }
  var made = DRV.createFolder(ROOT);
  idxSet_('root', made.getId()); cachePut_('root', made.getId(), CACHE_TTL_ID);
  return made;
}

function sub_(parent, name) {
  return dirIn_(parent, name);
}

function projectFolder_(pid) {
  if (!pid) throw new Error('Project not found');
  var key = 'd:' + root_().getId() + ':p_' + pid;
  var id = cacheGet_(key) || idxGet_(key);
  if (id) {
    try {
      var hit = DRV.getFolderById(id);
      if (!hit.isTrashed()) { cachePut_(key, id, CACHE_TTL_ID); return hit; }
    } catch (e) { /* stale id, heal below */ }
    idxDel_(key); cacheDrop_(key);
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

function writeJson_(folder, name, obj) {
  var f = jsonFile_(folder, name, obj);
  try { if (f.getName() !== name) f.setName(name); } catch (e) { /* rename best effort */ }
  f.setContent(JSON.stringify(obj));
  cachePut_('j:' + folder.getId() + ':' + name, obj);
  return obj;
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

function need_(ctx, levels) {
  if (levels.indexOf(ctx.role) < 0) {
    throw new Error('Forbidden: requires ' + levels.join('/') + ' (got ' + ctx.role + ')');
  }
}
