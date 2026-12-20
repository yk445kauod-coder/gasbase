/**
 * Hosting v2: sites with nested assets, framework modes, env vars, bindings,
 * edge functions and GitHub deploys.
 *
 * Layout: p_<pid>/hosting.json holds every site's config; the bytes live in
 * p_<pid>/sites/<site>/<path segments>, with _manifest.json caching path →
 * file id so serving never walks Drive.
 */

var SITE_MAX_FILE = 20 * 1024 * 1024;
var SITE_MAX_FILES = 500;
var SITE_MAX_FN = 60000;
var SITE_MODES = { static: 1, spa: 1, function: 1 };

var SITE_MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  xml: 'application/xml; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject', wasm: 'application/wasm',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  pdf: 'application/pdf', zip: 'application/zip', webmanifest: 'application/manifest+json'
};

function siteMime_(path) {
  var ext = String(path || '').split('.').pop().toLowerCase();
  return SITE_MIME[ext] || 'application/octet-stream';
}

function siteIsText_(mime) {
  return /^text\/|json|xml|javascript|svg|manifest/.test(String(mime || ''));
}

/* ---------------- config ---------------- */

function hostingGet_(pid) {
  var h = readJson_(projectFolder_(pid), 'hosting.json', null);
  if (!h || !h.sites) h = { version: 2, sites: {} };
  return h;
}

function hostingSave_(pid, h) {
  h.version = 2;
  return writeJson_(projectFolder_(pid), 'hosting.json', h);
}

function siteKey_(name) {
  var n = String(name || 'default').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!n) n = 'default';
  return n.slice(0, 40);
}

function siteCfg_(pid, name) {
  var h = hostingGet_(pid);
  var n = siteKey_(name);
  if (!h.sites[n]) {
    h.sites[n] = {
      name: n, mode: 'static', entry: 'index.html', fallback: 'index.html',
      framework: 'static', env: {}, bindings: [], functions: {},
      source: null, createdAt: now_(), updated: now_()
    };
  }
  var s = h.sites[n];
  s.env = s.env || {}; s.bindings = s.bindings || []; s.functions = s.functions || {};
  return { hosting: h, site: s };
}

/* ---------------- paths & folders ---------------- */

function sitePath_(path) {
  var p = String(path || '').trim().replace(/\\/g, '/');
  p = p.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!p) p = 'index.html';
  var parts = p.split('/').filter(function (x) { return x && x !== '.'; });
  if (parts.indexOf('..') >= 0) throw new Error('Invalid path');
  if (!parts.length) parts = ['index.html'];
  p = parts.join('/');
  if (p.length > 240) throw new Error('Path is too long');
  return p;
}

function siteDir_(pid, name, create) {
  var root = sub_(projectFolder_(pid), 'sites');
  var site = sub_(root, siteKey_(name));
  return create === false ? site : site;
}

function siteManifest_(pid, name) {
  var dir = siteDir_(pid, name);
  return readJson_(dir, '_manifest.json', { files: {} });
}

function siteManifestSave_(pid, name, m) {
  return writeJson_(siteDir_(pid, name), '_manifest.json', m);
}

function siteParentFolder_(pid, name, path, create) {
  var dir = siteDir_(pid, name);
  var parts = sitePath_(path).split('/');
  parts.pop();
  for (var i = 0; i < parts.length; i++) dir = sub_(dir, parts[i]);
  return dir;
}

/* ---------------- files ---------------- */

/* Request bodies can arrive as a Blob (multipart/form-data) or a plain
   string (JSON), and String(blob) is the literal "Blob" — normalise first. */
function textOf_(v) {
  if (v && typeof v.getDataAsString === 'function') return v.getDataAsString();
  return String(v === undefined || v === null ? '' : v);
}

function siteFilePut_(pid, name, path, content, encoding) {
  var cfg = siteCfg_(pid, name);
  var p = sitePath_(path);
  var mime = siteMime_(p);
  var blob;
  if (encoding === 'base64') {
    var bytes = Utilities.base64Decode(textOf_(content));
    if (bytes.length > SITE_MAX_FILE) throw new Error('File is larger than 20MB');
    blob = Utilities.newBlob(bytes, mime, p.split('/').pop());
  } else {
    var text = textOf_(content);
    if (text.length > SITE_MAX_FILE) throw new Error('File is larger than 20MB');
    blob = Utilities.newBlob(text, mime, p.split('/').pop());
  }

  var m = siteManifest_(pid, name);
  if (!m.files[p] && Object.keys(m.files).length >= SITE_MAX_FILES) {
    throw new Error('The site hit the maximum size (' + SITE_MAX_FILES + '  files)');
  }

  var folder = siteParentFolder_(pid, name, p, true);
  var base = p.split('/').pop();
  var file = fileIn_(folder, base, null);
  if (file) {
    /* File.setContent() stringifies its argument, so a Blob would be stored
       as the literal text "Blob" — replace the file instead. */
    file.setTrashed(true);
    file = folder.createFile(blob);
  } else {
    file = fileIn_(folder, base, function () { return folder.createFile(blob); });
  }

  m.files[p] = {
    id: file.getId(), size: file.getSize(), mime: mime,
    updated: now_(), etag: Utilities.base64EncodeWebSafe(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_1, p + ':' + file.getLastUpdated().getTime()))
  };
  siteManifestSave_(pid, name, m);
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return { path: p, size: m.files[p].size, mime: mime, url: sitePublicUrl_(pid, p) };
}

function siteFileDelete_(pid, name, path) {
  var p = sitePath_(path);
  var m = siteManifest_(pid, name);
  if (!m.files[p]) return { deleted: 0 };
  try { DRV.getFileById(m.files[p].id).setTrashed(true); } catch (e) {}
  delete m.files[p];
  siteManifestSave_(pid, name, m);
  return { deleted: 1, path: p };
}

function siteFiles_(pid, name) {
  var m = siteManifest_(pid, name);
  return Object.keys(m.files).sort().map(function (p) {
    var f = m.files[p];
    return { path: p, size: f.size, mime: f.mime, updated: f.updated, url: sitePublicUrl_(pid, p) };
  });
}

function sitePublicUrl_(pid, path) {
  return 'https://gasbase.pages.dev/s/' + pid + '/' + String(path || '').split('/').map(encodeURIComponent).join('/');
}

/* bulk publish: one Drive write per file, manifest saved once */
function sitePublish_(pid, input) {
  var name = input.site || 'default';
  var files = input.files || [];
  if (!Array.isArray(files) || !files.length) throw new Error('No files to publish');
  var cfg = siteCfg_(pid, name);
  var m = siteManifest_(pid, name);
  var diff = siteDiff_(m, files);
  siteDeployRecord_(pid, name, input.label || '', diff);
  var written = 0, bytes = 0;
  files.forEach(function (f) {
    var p = sitePath_(f.path);
    var mime = siteMime_(p);
    var blob = f.encoding === 'base64'
      ? Utilities.newBlob(Utilities.base64Decode(String(f.content || '')), mime, p.split('/').pop())
      : Utilities.newBlob(textOf_(f.content), mime, p.split('/').pop());
    var folder = siteParentFolder_(pid, name, p, true);
    var base = p.split('/').pop();
    var file = fileIn_(folder, base, null);
    /* File.setContent only accepts a String — passing a Blob writes "Blob".
       Replacing the file keeps binary uploads intact on re-publish. */
    if (file) file.setTrashed(true);
    file = fileIn_(folder, base, function () { return folder.createFile(blob); });
    m.files[p] = {
      id: file.getId(), size: file.getSize(), mime: mime, updated: now_(),
      etag: Utilities.base64EncodeWebSafe(Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_1, p + ':' + file.getLastUpdated().getTime()))
    };
    written++; bytes += file.getSize();
  });
  siteManifestSave_(pid, name, m);
  if (input.mode && SITE_MODES[input.mode]) cfg.site.mode = input.mode;
  if (input.entry) cfg.site.entry = sitePath_(input.entry);
  if (input.fallback) cfg.site.fallback = sitePath_(input.fallback);
  if (input.framework) cfg.site.framework = String(input.framework).slice(0, 24);
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return { site: cfg.site.name, written: written, bytes: bytes, mode: cfg.site.mode, diff: diff };
}

/* ---------------- serving ---------------- */

function siteReadFile_(pid, name, path) {
  var m = siteManifest_(pid, name);
  var rec = m.files[path];
  if (!rec) return null;
  var file;
  try { file = DRV.getFileById(rec.id); } catch (e) { return null; }
  var blob = file.getBlob();
  var text = siteIsText_(rec.mime) ? blob.getDataAsString() : null;
  return {
    path: path, mime: rec.mime, etag: rec.etag, size: rec.size,
    text: text, base64: text === null ? Utilities.base64Encode(blob.getBytes()) : null
  };
}

/**
 * Resolves one request: exact file, then SPA fallback, then 404 — or hands the
 * request to a function when the site runs in function mode.
 */
function siteServe_(pid, name, path) {
  var cfg = siteCfg_(pid, name);
  var site = cfg.site;
  var p = sitePath_(path);
  var fnCall = p.match(/^__fn\/([a-z0-9_-]{1,32})$/);
  if (fnCall) {
    if (!site.functions[fnCall[1]]) return { found: false, status: 404, html: notFoundPage_(p), site: site.name, mode: site.mode };
    return { found: false, function: fnCall[1], site: site.name, mode: site.mode };
  }
  var hit = siteReadFile_(pid, name, p);

  if (!hit && p !== 'index.html' && /\/$/.test(String(path || ''))) {
    hit = siteReadFile_(pid, name, p.replace(/\/$/, '') + '/index.html');
  }

  if (!hit) {
    var routed = siteFnMatch_(site, p);
    if (routed) return { found: false, function: routed, site: site.name, mode: site.mode };
  }

  if (!hit && site.mode === 'spa') hit = siteReadFile_(pid, name, site.fallback || 'index.html');

  if (!hit && site.mode === 'function') {
    var fn = site.functions.fetch ? 'fetch' : (site.functions.handler ? 'handler' : null);
    if (fn) return { found: false, function: fn, site: site.name, mode: site.mode };
  }

  if (!hit) {
    return { found: false, status: 404, html: notFoundPage_(p), site: site.name, mode: site.mode };
  }

  var body = hit.text;
  if (hit.mime.indexOf('text/html') === 0) body = siteInject_(pid, site, hit.text);
  return {
    found: true, path: hit.path, mime: hit.mime, etag: hit.etag, size: hit.size,
    text: body, base64: hit.base64, site: site.name, mode: site.mode
  };
}

/* public env + site meta injected into every HTML page */
function siteInject_(pid, site, html) {
  var env = sitePublicEnv_(pid, site.name);
  var payload = { site: site.name, project: pid, env: env };
  var tag = '<script>window.__MB__=' + JSON.stringify(payload).replace(/</g, '\\u003c') + ';</script>';
  var out = String(html || '');
  if (out.indexOf('<!--%MB_ENV%-->') >= 0) return out.replace('<!--%MB_ENV%-->', tag);
  if (/<\/head>/i.test(out)) return out.replace(/<\/head>/i, tag + '</head>');
  return tag + out;
}

/* ---------------- env vars ---------------- */

function siteEnvSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var key = String(input.key || '').trim();
  if (!/^[A-Z][A-Z0-9_]{0,48}$/.test(key)) throw new Error('Key must be uppercase letters and digits (e.g. API_URL)');
  var value = String(input.value === undefined ? '' : input.value);
  if (value.length > 8000) throw new Error('Value is too long');
  var secret = input.secret !== false;
  /* secret values never touch hosting.json */
  if (secret) {
    if (value) secretSet_(pid, 'site:' + cfg.site.name, key, value);
    value = '';
  }
  cfg.site.env[key] = { value: value, secret: secret, updated: now_() };
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return siteEnvList_(pid, cfg.site.name);
}

function siteEnvDelete_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var k = String(input.key || '');
  secretDel_(pid, 'site:' + cfg.site.name, k);
  delete cfg.site.env[k];
  hostingSave_(pid, cfg.hosting);
  return siteEnvList_(pid, cfg.site.name);
}

function siteEnvList_(pid, name) {
  var cfg = siteCfg_(pid, name);
  return Object.keys(cfg.site.env).sort().map(function (k) {
    var e = cfg.site.env[k];
    return { key: k, secret: !!e.secret, value: e.secret ? '••••••' + String(e.value).slice(-4) : e.value, updated: e.updated };
  });
}

function sitePublicEnv_(pid, name) {
  var cfg = siteCfg_(pid, name);
  var out = {};
  Object.keys(cfg.site.env).forEach(function (k) {
    if (!cfg.site.env[k].secret) out[k] = cfg.site.env[k].value;
  });
  return out;
}

/* ---------------- bindings ---------------- */


function siteBindingSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var b = {
    name: String(input.name || '').trim().toUpperCase(),
    type: String(input.type || 'table')
  };
  if (!/^[A-Z][A-Z0-9_]{0,24}$/.test(b.name)) throw new Error('Binding name must be uppercase (e.g. DB)');
  if (['table', 'files', 'secret'].indexOf(b.type) < 0) throw new Error('Unsupported type');
  if (b.type === 'table') {
    var t = String(input.table || '').trim();
    if (!schemaGet_(pid).tables[t]) throw new Error('Table not found: ' + t);
    b.table = t;
  } else if (b.type === 'files') {
    b.folder = String(input.folder || '').trim().slice(0, 80);
  } else {
    var key = String(input.key || '').trim();
    if (!cfg.site.env[key]) throw new Error('Variable not found: ' + key);
    b.key = key;
  }
  cfg.site.bindings = cfg.site.bindings.filter(function (x) { return x.name !== b.name; });
  cfg.site.bindings.push(b);
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return cfg.site.bindings;
}

function siteBindingDelete_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  cfg.site.bindings = cfg.site.bindings.filter(function (x) { return x.name !== String(input.name || '').toUpperCase(); });
  hostingSave_(pid, cfg.hosting);
  return cfg.site.bindings;
}

/* ---------------- edge functions ---------------- */

/* ---------------- async tolerance ----------------
 * Apps Script has no await: mb.* are synchronous. Editors and agents keep
 * writing `async`/`await`, so we strip them at save time (outside strings and
 * comments) instead of failing at runtime. */
function stripAsync_(src) {
  var out = '', i = 0, n = src.length, removed = 0;
  function word(c) { return /[A-Za-z0-9_$]/.test(c); }
  function nextWord(from) {
    var j = from;
    while (j < n && /\s/.test(src.charAt(j))) j++;
    var st = j;
    while (j < n && word(src.charAt(j))) j++;
    return src.slice(st, j);
  }
  while (i < n) {
    var c = src.charAt(i);
    if (c === '"' || c === "'" || c === '`') {
      var q = c; out += c; i++;
      while (i < n) {
        var d = src.charAt(i);
        if (d === '\\') { out += d + src.charAt(i + 1); i += 2; continue; }
        out += d; i++;
        if (d === q) break;
      }
      continue;
    }
    if (c === '/' && src.charAt(i + 1) === '/') {
      var nl = src.indexOf('\n', i); if (nl < 0) nl = n;
      out += src.slice(i, nl); i = nl; continue;
    }
    if (c === '/' && src.charAt(i + 1) === '*') {
      var close = src.indexOf('*/', i + 2); close = close < 0 ? n : close + 2;
      out += src.slice(i, close); i = close; continue;
    }
    if (word(c)) {
      var st = i;
      while (i < n && word(src.charAt(i))) i++;
      var w = src.slice(st, i);
      if (w === 'await') { removed++; while (i < n && /\s/.test(src.charAt(i))) i++; continue; }
      if (w === 'async') {
        var j = i;
        while (j < n && /\s/.test(src.charAt(j))) j++;
        var nxt = nextWord(i);
        var after = src.slice(j, j + 8);
        var arrow = nxt && /^\s*=>/.test(src.slice(j + nxt.length));
        if (after === 'function' || src.charAt(j) === '(' || arrow) {
          removed++; i = j; continue;
        }
      }
      out += w; continue;
    }
    out += c; i++;
  }
  return { code: out, removed: removed };
}

/* Normalises a route: '/api/users', '/api/*' or '' (no route). */
function siteFnRoute_(v) {
  var r = String(v || '').trim();
  if (!r) return '';
  if (r.charAt(0) !== '/') r = '/' + r;
  r = r.replace(/\/+$/, '');
  return r || '/';
}

/* First function whose route matches this path; '/*' matches a subtree. */
function siteFnMatch_(site, p) {
  var target = '/' + String(p || '').replace(/^\/+/, '');
  var fns = site.functions || {};
  var names = Object.keys(fns);
  for (var i = 0; i < names.length; i++) {
    var route = fns[names[i]] && fns[names[i]].route;
    if (!route) continue;
    if (route === target) return names[i];
    if (route.slice(-2) === '/*' && target.indexOf(route.slice(0, -1)) === 0) return names[i];
  }
  return null;
}

function siteFnLog_(pid, cfg, name, entry) {
  try {
    var f = cfg.site.functions[name];
    if (!f) return;
    f.runs = (f.runs || 0) + 1;
    f.lastRun = now_();
    f.logs = (f.logs || []).concat([entry]).slice(-25);
    hostingSave_(pid, cfg.hosting);
  } catch (e) { /* logging must never fail a request */ }
}

/* ---------------- custom domain ----------------
   Firebase asks for a CNAME to its own host; ours is the same idea: point the
   domain at gasbase.pages.dev and the edge resolves host -> project. */
function siteDomain_(v) {
  return String(v || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
}

function siteDomainGet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  return {
    domain: cfg.site.domain || '',
    target: 'gasbase.pages.dev',
    url: cfg.site.domain ? 'https://' + cfg.site.domain : '',
    verified: !!cfg.site.domainVerified
  };
}

function siteDomainSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var d = siteDomain_(input.domain);
  if (!d) {
    cfg.site.domain = ''; cfg.site.domainVerified = false;
    hostingSave_(pid, cfg.hosting);
    return { domain: '' };
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d)) {
    throw new Error('That is not a valid domain');
  }
  cfg.site.domain = d;
  cfg.site.domainVerified = false;
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return { domain: d, target: 'gasbase.pages.dev' };
}

/* DNS over HTTPS — Apps Script has no resolver of its own. */
function siteDomainVerify_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var d = cfg.site.domain;
  if (!d) throw new Error('Set a domain first');
  var res = UrlFetchApp.fetch('https://dns.google/resolve?name=' + encodeURIComponent(d) + '&type=CNAME', {
    muteHttpExceptions: true
  });
  var j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) { j = {}; }
  var answers = (j.Answer || []).map(function (a) {
    return String(a.data || '').toLowerCase().replace(/\.$/, '');
  });
  var ok = answers.some(function (v) { return v === 'gasbase.pages.dev' || /\.pages\.dev$/.test(v); });
  if (ok) { cfg.site.domainVerified = true; hostingSave_(pid, cfg.hosting); }
  return { domain: d, verified: ok, answers: answers.slice(0, 5), target: 'gasbase.pages.dev' };
}

/* Hands the domain to the hosting edge, which owns the Cloudflare token and
   attaches the hostname to the Pages project for the user. */
function siteRateSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var v = Math.max(0, Math.min(100000, parseInt(input.rateAll, 10) || 0));
  cfg.site.rateAll = v;
  hostingSave_(pid, cfg.hosting);
  return { rateAll: v };
}

function siteDomainDetach_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var d = cfg.site.domain;
  if (!d) return { ok: true, domain: '' };
  var res = UrlFetchApp.fetch('https://gasbase.pages.dev/__mb/domain/detach', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ domain: d })
  });
  var j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) { j = {}; }
  if (j.ok) {
    cfg.site.domain = '';
    cfg.site.domainVerified = false;
    cfg.site.domainAttached = false;
    hostingSave_(pid, cfg.hosting);
  }
  return j;
}

function siteDomainAttach_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var d = cfg.site.domain;
  if (!d) throw new Error('Set a domain first');
  var res = UrlFetchApp.fetch('https://gasbase.pages.dev/__mb/domain/attach', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ domain: d, project: pid })
  });
  var j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) { j = {}; }
  if (j.ok) {
    cfg.site.domainVerified = true;
    cfg.site.domainAttached = true;
    hostingSave_(pid, cfg.hosting);
  }
  return j;
}

/* host -> project, used by the edge when a custom domain is hit */
function siteByDomain_(input) {
  var host = siteDomain_(input.domain);
  if (!host) return null;
  var list = projectsAll_();
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    var cfg = null;
    try { cfg = siteCfg_(p.id, 'default'); } catch (e) { continue; }
    if (cfg && cfg.site && cfg.site.domain === host) {
      return { project: p.id, site: cfg.site.name || 'default', domain: host };
    }
  }
  return null;
}

function siteFnPut_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var name = String(input.name || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!name) throw new Error('Function name is required');
  var raw = String(input.code || '');
  if (!raw.trim()) throw new Error('Code is empty');
  var fixed = stripAsync_(raw);
  var code = fixed.code;
  if (code.length > SITE_MAX_FN) throw new Error('Code is larger than 60KB');
  try {
    new Function('req', 'env', 'mb', code);
  } catch (e) {
    throw new Error('Code error: ' + String(e && e.message ? e.message : e));
  }
  var prev = cfg.site.functions[name] || {};
  var route = siteFnRoute_(input.route);
  if (route) {
    Object.keys(cfg.site.functions).forEach(function (other) {
      if (other !== name && cfg.site.functions[other].route === route) {
        throw new Error('Route ' + route + ' is already used by ' + other);
      }
    });
  }
  var methods = String(input.methods || 'GET,POST').split(',').map(function (m) {
    return String(m).trim().toUpperCase();
  }).filter(function (m) {
    return /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(m);
  });
  if (!methods.length) methods = ['GET', 'POST'];
  var fnEnv = prev.env || {};
  if (input.env !== undefined) {
    var parsed = siteFnEnvParse_(input.env);
    var scope = 'fn:' + name;
    Object.keys(prev.env || {}).forEach(function (k) {
      if (!(k in parsed)) secretDel_(pid, scope, k);
    });
    Object.keys(parsed).forEach(function (k) {
      /* an empty value keeps what is already stored, so the UI never has to
         show a secret back to the user */
      if (parsed[k]) secretSet_(pid, scope, k, parsed[k]);
    });
    fnEnv = {};
    Object.keys(parsed).forEach(function (k) { fnEnv[k] = ''; });
  }
  var rate = prev.rate || 0;
  if (input.rate !== undefined) {
    rate = Math.max(0, Math.min(600, parseInt(input.rate, 10) || 0));
  }
  var rateIp = prev.rateIp || 0;
  if (input.rateIp !== undefined) {
    rateIp = Math.max(0, Math.min(600, parseInt(input.rateIp, 10) || 0));
  }
  cfg.site.functions[name] = {
    code: code, updated: now_(), runs: prev.runs || 0, stripped: fixed.removed,
    route: route, methods: methods, cors: input.cors !== false, logs: prev.logs || [],
    env: fnEnv, rate: rate, rateIp: rateIp, cron: prev.cron || '', cronNext: prev.cronNext || 0,
    cronLast: prev.cronLast || '', cronStatus: prev.cronStatus || 0, cronLog: prev.cronLog || []
  };
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return { name: name, bytes: code.length, stripped: fixed.removed };
}

function siteFnDelete_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  delete cfg.site.functions[String(input.name || '')];
  hostingSave_(pid, cfg.hosting);
  return siteFns_(pid, cfg.site.name);
}

function siteFns_(pid, name) {
  var cfg = siteCfg_(pid, name);
  return Object.keys(cfg.site.functions).sort().map(function (n) {
    var f = cfg.site.functions[n];
    return {
      name: n, bytes: (f.code || '').length, updated: f.updated, runs: f.runs || 0,
      route: f.route || '', methods: f.methods || ['GET', 'POST'], cors: f.cors !== false,
      lastRun: f.lastRun || '', logs: (f.logs || []).slice(-8)
    };
  });
}

function siteFnGet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var f = cfg.site.functions[String(input.name || '')];
  if (!f) throw new Error('Function not found');
  return {
    name: String(input.name), code: f.code, updated: f.updated, runs: f.runs || 0,
    route: f.route || '', methods: f.methods || ['GET', 'POST'], cors: f.cors !== false,
    env: f.env || {}, rate: f.rate || 0, rateIp: f.rateIp || 0, cron: f.cron || '',
    cronLast: f.cronLast || '', cronStatus: f.cronStatus || 0, cronLog: f.cronLog || [],
    logs: (f.logs || []).slice(-25)
  };
}

/* table binding surface handed to functions */
function siteTableBinding_(pid, table) {
  return {
    all: function (filter) {
      var rows = tableRows_(pid, table);
      if (!filter) return rows;
      return rows.filter(function (r) {
        return Object.keys(filter).every(function (k) { return r[k] === filter[k]; });
      });
    },
    get: function (id) {
      var rows = tableRows_(pid, table);
      for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
      return null;
    },
    insert: function (doc) {
      var rows = tableRows_(pid, table);
      var row = doc || {};
      row.id = row.id || ('r' + uuid_().replace(/-/g, '').slice(0, 12));
      row._created = row._created || now_();
      rows.push(row);
      tableRowsSave_(pid, table, rows);
      return row;
    },
    update: function (id, patch) {
      var rows = tableRows_(pid, table);
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].id === id) {
          rows[i] = Object.assign({}, rows[i], patch, { id: id, _updated: now_() });
          tableRowsSave_(pid, table, rows);
          return rows[i];
        }
      }
      return null;
    },
    remove: function (id) {
      var rows = tableRows_(pid, table);
      var kept = rows.filter(function (r) { return r.id !== id; });
      tableRowsSave_(pid, table, kept);
      return rows.length - kept.length;
    }
  };
}

function siteFilesBinding_(pid, folder) {
  return {
    list: function () { return fileList_(pid, folder || ''); },
    get: function (idOrName) {
      var l = fileList_(pid, folder || '');
      for (var i = 0; i < l.files.length; i++) if (l.files[i].id === idOrName || l.files[i].name === idOrName) return fileGet_(pid, l.files[i].id);
      return null;
    },
    put: function (name, text, mime) {
      return fileUpload_(pid, {
        name: name, folder: folder || '', mimeType: mime || 'text/plain',
        dataBase64: Utilities.base64Encode(String(text || ''), Utilities.Charset.UTF_8)
      });
    },
    del: function (id) { return fileDelete_(pid, id); }
  };
}

/* Secret values live in Script Properties — hosting.json is a Drive file that
   gets synced and shared, so it keeps the key names only. */
function secretKey_(pid, scope, key) { return 'mb:' + pid + ':' + scope + ':' + key; }
function secretSet_(pid, scope, key, val) {
  PropertiesService.getScriptProperties().setProperty(secretKey_(pid, scope, key), String(val));
}
function secretGet_(pid, scope, key) {
  return PropertiesService.getScriptProperties().getProperty(secretKey_(pid, scope, key));
}
function secretDel_(pid, scope, key) {
  PropertiesService.getScriptProperties().deleteProperty(secretKey_(pid, scope, key));
}

var SITE_CRON_MS = { '5m': 300000, '15m': 900000, '1h': 3600000, '6h': 21600000, '1d': 86400000 };

/* KEY=value lines -> {KEY: value}; secrets live with the function, not the site */
function siteFnEnvParse_(raw) {
  var out = {};
  if (!raw) return out;
  var lines = typeof raw === 'string' ? raw.split(/\r?\n/) : [];
  lines.forEach(function (line) {
    var t = String(line).trim();
    if (!t || t.charAt(0) === '#') return;
    var i = t.indexOf('=');
    if (i < 1) return;
    var k = t.slice(0, i).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    var v = t.slice(i + 1).trim();
    if (v.length > 2 && (v.charAt(0) === '"' || v.charAt(0) === "'")) v = v.slice(1, -1);
    if (k && Object.keys(out).length < 40) out[k] = v.slice(0, 2000);
  });
  return out;
}


/* One time trigger runs every scheduled function; created only when needed. */
function siteCronSync_(hosting) {
  try {
    var existing = ScriptApp.getProjectTriggers().filter(function (t) {
      return t.getHandlerFunction() === 'gasbaseCronTick';
    });
    var want = false;
    Object.keys((hosting && hosting.sites) || {}).forEach(function (n) {
      var fns = hosting.sites[n].functions || {};
      Object.keys(fns).forEach(function (k) { if (fns[k].cron) want = true; });
    });
    if (!want) {
      existing.forEach(function (t) { ScriptApp.deleteTrigger(t); });
      return { active: false, removed: existing.length };
    }
    if (!existing.length) {
      ScriptApp.newTrigger('gasbaseCronTick').timeBased().everyMinutes(5).create();
      return { active: true, created: 1 };
    }
    return { active: true, existing: existing.length };
  } catch (e) {
    var msg = String((e && e.message) || e);
    return {
      active: false,
      /* only a real authorization problem needs the human; anything else is a
         bug we want to see verbatim instead of blaming the scope */
      needsAuth: /authoriz|permission|scope|oauth|consent/i.test(msg),
      error: msg
    };
  }
}

/* The scheduler needs the script.scriptapp grant, which Google only hands out
   through a consent screen. Both helpers exist so the owner (or scripts.run
   with an owner token) can set it up without hunting through menus. */
function cronBootstrap() {
  var have = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'gasbaseCronTick';
  });
  if (have.length) return 'already:' + have.length;
  ScriptApp.newTrigger('gasbaseCronTick').timeBased().everyMinutes(5).create();
  return 'created';
}

function cronScopeCheck() {
  try {
    var list = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
    return 'OK triggers=' + list.length + ' ' + list.join(',');
  } catch (e) {
    return 'MISSING SCOPE: ' + String((e && e.message) || e);
  }
}

function siteFnCronSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var name = String(input.name || '');
  var rec = cfg.site.functions[name];
  if (!rec) throw new Error('Function not found: ' + name);
  var s = String(input.cron || '');
  if (s && !SITE_CRON_MS[s]) throw new Error('Schedule must be 5m, 15m, 1h, 6h, 1d or empty');
  rec.cron = s;
  rec.cronNext = s ? Date.now() + SITE_CRON_MS[s] : 0;
  hostingSave_(pid, cfg.hosting);
  return { cron: s, next: rec.cronNext, triggers: siteCronSync_(cfg.hosting) };
}

/* Time-driven entry point: runs every function whose next slot has passed. */
function gasbaseCronTick() {
  var now = Date.now();
  var ran = [];
  projectsAll_().forEach(function (p) {
    var h = null;
    try { h = hostingGet_(p.id); } catch (e) { return; }
    if (!h || !h.sites) return;
    var dirty = false;
    Object.keys(h.sites).forEach(function (sn) {
      var fns = h.sites[sn].functions || {};
      Object.keys(fns).forEach(function (k) {
        var rec = fns[k];
        if (!rec.cron || !SITE_CRON_MS[rec.cron]) return;
        if (now < Number(rec.cronNext || 0)) return;
        rec.cronNext = now + SITE_CRON_MS[rec.cron];
        rec.cronLast = new Date(now).toISOString();
        dirty = true;
        var t0 = Date.now();
        try {
          var r = siteFnInvoke_(p.id, {
            site: sn, name: k, test: true,
            req: { method: 'GET', path: rec.route || '/', query: {}, headers: {}, body: '' }
          });
          rec.cronStatus = r.status;
        } catch (e) {
          rec.cronStatus = 0;
        }
        rec.cronLog = (rec.cronLog || []).concat([{
          at: rec.cronLast, status: rec.cronStatus, ms: Date.now() - t0
        }]).slice(-50);
        ran.push(sn + '/' + k + ':' + rec.cronStatus);
      });
    });
    if (dirty) hostingSave_(p.id, h);
  });
  return ran;
}

function siteFnEnv_(pid, site) {
  var env = {};
  site.bindings.forEach(function (b) {
    if (b.type === 'table') env[b.name] = siteTableBinding_(pid, b.table);
    else if (b.type === 'files') env[b.name] = siteFilesBinding_(pid, b.folder);
    else if (b.type === 'secret') env[b.name] = siteEnvValue_(pid, site, b.key);
  });
  env.ENV = {};
  Object.keys(site.env).forEach(function (k) { env.ENV[k] = siteEnvValue_(pid, site, k); });
  return env;
}

function siteEnvValue_(pid, site, key) {
  var v = secretGet_(pid, 'site:' + site.name, key);
  if (v !== null && v !== undefined) return v;
  return String((site.env[key] || {}).value || '');
}

/**
 * Runs one function synchronously. The code receives (req, env, mb) and may
 * return a string, or {status, body, headers, type}.
 */
/* Shared CORS headers for site functions. */
/* Shadowed inside user functions so the body cannot reach Drive, the script
   properties that index every project, or the storage helpers. */
var FN_DENY = [
  'DriveApp', 'Drive', 'PropertiesService', 'CacheService', 'LockService',
  'UrlFetchApp', 'ScriptApp', 'Session', 'MailApp', 'GmailApp', 'SpreadsheetApp',
  'DocumentApp', 'CalendarApp', 'ContactsApp', 'FormApp', 'SlidesApp',
  'Utilities', 'XmlService',
  'readJson_', 'writeJson_', 'root_', 'dbFolder_', 'projectFolder_', 'projectsAll_',
  'props_', 'secretGet_', 'requireProject_', 'schemaGet_', 'platform_',
  'tableRows_', 'usersAll_', 'siteCfg_', 'hostingGet_'
];

function fnCors_(rec) {
  return rec.cors === false ? {} : {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization, x-mb-key',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS'
  };
}

/* The site-wide, per-IP and per-function limits were the same block three
   times with a different cache slot and number. Returns a 429 or null. */
function fnRateHit_(slot, limit, message, cors, name) {
  if (!(limit > 0)) return null;
  var cache = CacheService.getScriptCache();
  var used = Number(cache.get(slot) || 0) + 1;
  cache.put(slot, String(used), 120);
  if (used <= limit) return null;
  return {
    status: 429, type: 'application/json; charset=utf-8', ms: 0, function: name,
    headers: Object.assign({}, cors, { 'retry-after': '60' }),
    body: JSON.stringify({ error: message, limit: limit, function: name })
  };
}

/* The mb object handed to user code. */
function fnApi_(pid, cfg, logs) {
  return {
    json: function (obj, status) {
      return { status: status || 200, type: 'application/json; charset=utf-8', body: JSON.stringify(obj) };
    },
    text: function (s, status, type) {
      return { status: status || 200, type: type || 'text/plain; charset=utf-8', body: String(s) };
    },
    html: function (s, status) { return { status: status || 200, type: 'text/html; charset=utf-8', body: String(s) }; },
    log: function () { logs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); },
    fetch: function (url, opts) {
      opts = opts || {};
      try {
        var res = UrlFetchApp.fetch(url, {
          method: opts.method || 'get',
          headers: opts.headers || {},
          payload: opts.body,
          contentType: opts.contentType || 'application/json',
          muteHttpExceptions: true,
          followRedirects: true
        });
        return { status: res.getResponseCode(), text: res.getContentText(), headers: res.getAllHeaders() };
      } catch (e) {
        var m = String((e && e.message) || e);
        if (/UrlFetchApp|permission|authorization/i.test(m)) {
          throw new Error('External permission needed once: open the editor, approve the scopes, then mb.fetch works.');
        }
        throw e;
      }
    },
    env: cfg.site.env,
    project: pid,
    site: cfg.site.name,
    now: now_()
  };
}

/* Agents usually write `function fetch(req, env, mb) {…}`; run it when the body
   only declares it, and keep the expression style working too. */
function fnInvokeSuffix_(name) {
  var cands = [name, name.replace(/[^A-Za-z0-9_$]/g, '_'), 'fetch', 'handler', 'main', 'run'];
  var seen = {};
  var invoke = '';
  cands.forEach(function (c) {
    if (!/^[A-Za-z_$][\w$]*$/.test(c) || seen[c]) return;
    seen[c] = 1;
    invoke += '\n;if (typeof ' + c + " === 'function') return " + c + '(req, env, mb);';
  });
  return invoke;
}

function siteFnInvoke_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var name = String(input.name || 'fetch');
  var rec = cfg.site.functions[name];
  if (!rec) throw new Error('Function not found: ' + name);

  var req = input.req || {};
  var logs = [];
  var started = Date.now();
  var method = String(req.method || 'GET').toUpperCase();
  var allow = (rec.methods && rec.methods.length) ? rec.methods : ['GET', 'POST'];
  var cors = fnCors_(rec);
  if (method === 'OPTIONS') {
    return { status: 204, type: 'text/plain; charset=utf-8', body: '', headers: cors, ms: 0, function: name };
  }

  var ip = String((req.headers && (req.headers['x-mb-ip'] || req.headers['cf-connecting-ip'])) || '');
  if (!input.test) {
    var minute = Math.floor(Date.now() / 60000);
    var hit = fnRateHit_('rls:' + pid + ':' + cfg.site.name + ':' + minute,
                        Number(cfg.site.rateAll), 'Rate limit exceeded for this site', cors, name)
           || fnRateHit_('rlip:' + pid + ':' + name + ':' + ip + ':' + minute,
                        ip ? Number(rec.rateIp) : 0, 'Rate limit exceeded for this IP', cors, name)
           || fnRateHit_('rl:' + pid + ':' + name + ':' + minute,
                        Number(rec.rate), 'Rate limit exceeded', cors, name);
    if (hit) return hit;
  }

  if (allow.indexOf(method) < 0) {
    return {
      status: 405, type: 'application/json; charset=utf-8', headers: cors, ms: 0, function: name,
      body: JSON.stringify({ error: 'Method not allowed', allow: allow, function: name })
    };
  }

  var mb = fnApi_(pid, cfg, logs);
  var invoke = fnInvokeSuffix_(name);

  var out;
  try {
    /* Apps Script has no sandbox, so user code runs in strict mode (which
       stops `this` from reaching the global object) with the dangerous
       globals and internal helpers shadowed by parameters, leaving them
       undefined inside the body. It is a fence, not a container: treat
       anyone who can publish a function as someone you would hand the
       Drive folder to. */
    var args = ['req', 'env', 'mb'].concat(FN_DENY);
    var fn = Function.apply(null, args.concat(["'use strict';" + rec.code + invoke]));
    var fenv = env_(pid, cfg.site);
    if (rec.env) {
      var scopeEnv = 'fn:' + name;
      Object.keys(rec.env).forEach(function (k) {
        var v = secretGet_(pid, scopeEnv, k);
        if (v === null || v === undefined) v = rec.env[k] || '';
        fenv.ENV[k] = v;
        if (fenv[k] === undefined) fenv[k] = v;
      });
    }
    out = fn(req, fenv, mb);
  } catch (err) {
    var msg = String(err && err.message ? err.message : err);
    siteFnLog_(pid, cfg, name, {
      at: now_(), ms: Date.now() - started, status: 500, method: method,
      path: String(req.path || ''), error: msg.slice(0, 120)
    });
    return {
      status: 500, type: 'application/json; charset=utf-8', headers: cors,
      body: JSON.stringify({ error: msg, function: name, logs: logs }),
      logs: logs, ms: Date.now() - started
    };
  }
  if (out && typeof out.then === 'function') {
    return {
      status: 500, type: 'application/json; charset=utf-8',
      body: JSON.stringify({
        error: 'The function returned a Promise. Apps Script has no await — use the synchronous mb.fetch / mb.db, or drop async.',
        function: name
      }),
      logs: logs, ms: Date.now() - started
    };
  }

  var res = normalizeFnResult_(out);
  res.logs = logs;
  res.ms = Date.now() - started;
  res.function = name;
  res.headers = Object.assign({}, cors, res.headers || {});
  siteFnLog_(pid, cfg, name, {
    at: now_(), ms: res.ms, status: res.status || 200, method: method,
    path: String(req.path || ''), error: ''
  });
  return res;
}


/* ---------------- GitHub push webhook ----------------
 * The edge endpoint /__mb/hooks/github/<project> forwards the raw body and the
 * X-Hub-Signature-256 header here. The secret lives in hosting.json and never
 * leaves the server, so an anon key cannot forge a deploy. */
var HOOK_MAX_FILES = 220;
var HOOK_MAX_BYTES = 9 * 1024 * 1024;

function hookNewSecret_() {
  return 'whk_' + Utilities.base64EncodeWebSafe(Utilities.getUuid() + Utilities.getUuid())
    .replace(/[^A-Za-z0-9]/g, '').slice(0, 36);
}

function siteHookGet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var h = cfg.site.hook || (cfg.site.hook = {});
  var fresh = false;
  if (!h.secret) { h.secret = hookNewSecret_(); fresh = true; }
  if (fresh) { cfg.site.updated = now_(); hostingSave_(pid, cfg.hosting); }
  return {
    site: cfg.site.name,
    url: 'https://gasbase.pages.dev/__mb/hooks/github/' + pid,
    secret: h.secret,
    repo: h.repo || '', branch: h.branch || 'main', root: h.root || '',
    mode: h.mode || '', enabled: h.enabled !== false, last: h.last || null
  };
}

function siteHookSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var h = cfg.site.hook || (cfg.site.hook = {});
  if (input.rotate) h.secret = hookNewSecret_();
  if (input.repo !== undefined) h.repo = String(input.repo || '').trim();
  if (input.branch !== undefined) h.branch = String(input.branch || 'main').trim() || 'main';
  if (input.root !== undefined) h.root = String(input.root || '').replace(/^\/+|\/+$/g, '');
  if (input.mode !== undefined) h.mode = String(input.mode || '');
  if (input.enabled !== undefined) h.enabled = !!input.enabled;
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return siteHookGet_(pid, { site: cfg.site.name });
}

function hookSign_(secret, obj) {
  var body = Utilities.base64EncodeWebSafe(JSON.stringify(obj));
  var mac = Utilities.computeHmacSha256Signature(body, secret);
  return 'mb1.' + body + '.' + Utilities.base64EncodeWebSafe(mac);
}

function hookCheck_(secret, token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'mb1') throw new Error('Invalid deploy token');
  var mac = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[1], secret));
  if (mac !== parts[2]) throw new Error('Invalid deploy token');
  var obj = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString());
  if (!obj.e || Date.parse(obj.e) < Date.now()) throw new Error('Token expired — send it again');
  return obj;
}

/* Step 1 of a push: verify GitHub's HMAC and hand the edge a short-lived
   publish token. No network calls here, so it works with the webapp scopes. */
function siteHookVerify_(pid, input) {
  var cfg = siteCfg_(pid, input.site || 'default');
  var h = cfg.site.hook || {};
  if (!h.secret) throw new Error('The webhook is not enabled — open the console and press generate secret');
  if (h.enabled === false) throw new Error('The webhook is paused from the console');
  var raw = String(input.body || '');
  if (!raw) throw new Error('Empty body');
  var sig = String(input.sig || '').replace(/^sha256=/i, '').toLowerCase();
  if (!sig) throw new Error('Missing X-Hub-Signature-256 header');
  var hex = Utilities.computeHmacSha256Signature(raw, h.secret).map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
  if (hex !== sig) throw new Error('Invalid signature');

  var data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('Invalid JSON'); }
  var ev = String(input.event || '');
  if (ev && ev !== 'push') return { skipped: 'event:' + ev };
  if (data.deleted) return { skipped: 'branch deleted' };

  var repo = String(((data.repository || {}).full_name) || h.repo || '');
  if (h.repo && repo !== h.repo) throw new Error('Different repository: ' + repo);
  var branch = String(data.ref || '').replace(/^refs\/heads\//, '');
  if (h.branch && branch !== h.branch) return { skipped: 'branch:' + branch };

  return {
    site: cfg.site.name, repo: repo, branch: branch, root: h.root || '',
    mode: h.mode || '', sha: String(data.after || ''),
    commit: String(((data.head_commit || {}).message) || '').slice(0, 140),
    by: String((((data.pusher || {}).name) || '')),
    token: hookSign_(h.secret, { p: pid, s: cfg.site.name, e: new Date(Date.now() + 10 * 60 * 1000).toISOString() })
  };
}

/* Step 2: the edge already downloaded the tree; publish those bytes. */
function siteHookPublish_(pid, input) {
  var cfg = siteCfg_(pid, input.site || 'default');
  var h = cfg.site.hook || {};
  if (!h.secret) throw new Error('The webhook is not enabled');
  var claim = hookCheck_(h.secret, input.token);
  if (claim.p !== pid || claim.s !== cfg.site.name) throw new Error('Token belongs to another project');
  var files = input.files || [];
  if (!Array.isArray(files) || !files.length) throw new Error('No files to deploy');

  var pub = sitePublish_(pid, { site: cfg.site.name, files: files, mode: input.mode || h.mode || '' });
  siteSourceSet_(pid, {
    site: cfg.site.name, repo: input.repo || h.repo || '', branch: input.branch || h.branch || '',
    root: input.root || h.root || '', sha: input.sha || '', framework: input.framework || '',
    files: files.length
  });
  h.last = {
    at: now_(), sha: String(input.sha || '').slice(0, 10), files: files.length,
    framework: input.framework || '', commit: input.commit || '', by: input.by || ''
  };
  cfg.site.hook = h;
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return { ok: true, published: true, files: files.length, sha: h.last.sha,
    framework: input.framework || '', url: 'https://gasbase.pages.dev/s/' + pid + '/' };
}

function env_(pid, site) { return siteFnEnv_(pid, site); }

function normalizeFnResult_(out) {
  if (out === undefined || out === null) return { status: 204, type: 'text/plain', body: '' };
  if (typeof out === 'string') {
    return { status: 200, type: /^\s*</.test(out) ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8', body: out };
  }
  if (typeof out === 'object') {
    var status = out.status || 200;
    var type = out.type || out.contentType || 'application/json; charset=utf-8';
    var body = out.body;
    if (body === undefined && out.json !== undefined) body = JSON.stringify(out.json);
    if (body === undefined) body = JSON.stringify(out);
    if (typeof body !== 'string') body = JSON.stringify(body);
    return { status: status, type: type, body: body, headers: out.headers || {} };
  }
  return { status: 200, type: 'text/plain; charset=utf-8', body: String(out) };
}

/* ---------------- github ---------------- */

/* The token is per project: each owner pastes their own PAT (ghp_… or
   github_pat_…) once and it never leaves this script's properties. */
function githubToken_(pid) {
  if (pid) {
    var own = props_().getProperty('GH_TOKEN_' + pid);
    if (own) return own;
  }
  return String(props_().getProperty('GITHUB_TOKEN') || '');
}

function siteGithubTokenSet_(token) {
  props_().setProperty('GITHUB_TOKEN', String(token || ''));
  return { set: !!token };
}

function ghRepo_(v) {
  var repo = String(v || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repository must be owner/repo');
  return repo;
}

function ghFetch_(url, accept, token) {
  var headers = { 'User-Agent': 'gasBase', 'Accept': accept || 'application/vnd.github+json' };
  var tok = token || githubToken_();
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true, followRedirects: true });
  var code = res.getResponseCode();
  if (code >= 400) {
    var body = res.getContentText().slice(0, 200);
    throw new Error('GitHub ' + code + ': ' + body);
  }
  return res;
}

/* ---------------- token connection ----------------
   A personal access token is the whole integration: paste it once, the
   account name comes back, and every repo the token can see is selectable. */
function ghCall_(pid, path, accept) {
  var tok = githubToken_(pid);
  if (!tok) throw new Error('Connect GitHub with a token first');
  var res = ghFetch_('https://api.github.com' + path, accept, tok);
  return JSON.parse(res.getContentText() || 'null');
}

function siteGithubConnect_(pid, input) {
  /* `pat`, not `token`: the auth layer reads payload.token as the session */
  var token = String(input.pat || input.token || '').trim();
  if (!token) throw new Error('Paste a GitHub token');
  if (!/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token)) {
    throw new Error('That is not a GitHub token — it starts with ghp_ or github_pat_');
  }
  var res = UrlFetchApp.fetch('https://api.github.com/user', {
    headers: { 'Authorization': 'Bearer ' + token, 'User-Agent': 'gasBase', 'Accept': 'application/vnd.github+json' },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code === 401) throw new Error('GitHub rejected the token (401) — it may be expired or revoked');
  if (code !== 200) throw new Error('GitHub ' + code + ': ' + res.getContentText().slice(0, 160));
  var me = JSON.parse(res.getContentText());
  props_().setProperty('GH_TOKEN_' + pid, token);
  props_().setProperty('GH_LOGIN_' + pid, String(me.login || ''));
  return {
    connected: true, login: me.login || '', name: me.name || '',
    avatar: me.avatar_url || '', repos: me.public_repos || 0
  };
}

function siteGithubStatus_(pid) {
  var tok = githubToken_(pid);
  return {
    connected: !!tok,
    login: String(props_().getProperty('GH_LOGIN_' + pid) || ''),
    shared: !!tok && !props_().getProperty('GH_TOKEN_' + pid)
  };
}

function siteGithubDisconnect_(pid) {
  props_().deleteProperty('GH_TOKEN_' + pid);
  props_().deleteProperty('GH_LOGIN_' + pid);
  return { connected: false };
}

function siteGithubRepos_(pid, input) {
  var page = Math.max(1, Number(input.page) || 1);
  var list = ghCall_(pid, '/user/repos?per_page=100&page=' + page +
    '&sort=updated&affiliation=owner,collaborator,organization_member') || [];
  return {
    page: page,
    hasMore: list.length === 100,
    repos: list.map(function (r) {
      return {
        full_name: r.full_name, private: !!r.private, branch: r.default_branch || 'main',
        pushed: r.pushed_at || r.updated_at || '', language: r.language || '',
        description: (r.description || '').slice(0, 90)
      };
    })
  };
}

function siteGithubBranches_(pid, input) {
  var repo = ghRepo_(input.repo);
  var list = ghCall_(pid, '/repos/' + repo + '/branches?per_page=100') || [];
  var meta = ghCall_(pid, '/repos/' + repo) || {};
  return {
    repo: repo,
    default: meta.default_branch || 'main',
    branches: list.map(function (b) { return b.name; })
  };
}

function siteGithubPreview_(pid, input) {
  var repo = String(input.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repository must be owner/repo');
  var branch = String(input.branch || 'main');
  var root = String(input.root || '').replace(/^\/+|\/+$/g, '');
  var res = ghFetch_('https://api.github.com/repos/' + repo + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1', null, githubToken_(pid));
  var tree = JSON.parse(res.getContentText()).tree || [];
  var files = tree.filter(function (n) {
    return n.type === 'blob' && (!root || n.path.indexOf(root + '/') === 0) &&
      !/(^|\/)(node_modules|\.git)\//.test(n.path) && n.size <= SITE_MAX_FILE;
  });
  var rel = files.map(function (n) { return root ? n.path.slice(root.length + 1) : n.path; });
  return {
    repo: repo, branch: branch, root: root,
    commit: (JSON.parse(res.getContentText()).sha || '').slice(0, 10),
    files: rel.slice(0, 40), total: files.length,
    framework: detectFramework_(rel)
  };
}

function detectFramework_(paths) {
  var has = function (re) { return paths.some(function (p) { return re.test(p); }); };
  if (has(/(^|\/)_next\//)) return 'next';
  if (has(/(^|\/)_astro\//)) return 'astro';
  if (has(/(^|\/)_app\/immutable\//)) return 'sveltekit';
  if (has(/(^|\/)assets\/.+-[A-Za-z0-9_]{6,}\.js$/)) return 'vite';
  if (has(/(^|\/)index\.html$/)) return 'static';
  return 'static';
}

function siteGithubDeploy_(pid, input) {
  var repo = ghRepo_(input.repo);
  var branch = String(input.branch || 'main');
  var root = String(input.root || '').replace(/^\/+|\/+$/g, '');
  var name = siteKey_(input.site || 'default');
  var cap = Math.min(Number(input.limit) || 400, SITE_MAX_FILES);
  var tok = githubToken_(pid);
  if (!tok) throw new Error('Connect GitHub with a token first');

  /* One request for the whole tree. The zipball honours the token, so private
     repos work — raw.githubusercontent.com ignores Authorization entirely. */
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/zipball/' + encodeURIComponent(branch), {
    headers: { 'Authorization': 'Bearer ' + tok, 'User-Agent': 'gasBase' },
    muteHttpExceptions: true, followRedirects: true
  });
  var code = res.getResponseCode();
  if (code >= 400) throw new Error('GitHub ' + code + ': ' + res.getContentText().slice(0, 160));
  var entries = Utilities.unzip(res.getBlob());
  if (!entries || !entries.length) throw new Error('The archive is empty');

  var files = [], bytes = 0, sha = '';
  for (var i = 0; i < entries.length && files.length < cap; i++) {
    var full = entries[i].getName();
    var cut = full.indexOf('/');
    if (cut < 0) continue;
    if (!sha) sha = full.slice(0, cut).split('-').pop();
    var path = full.slice(cut + 1);
    if (!path || path.slice(-1) === '/') continue;
    if (/(^|\/)(node_modules|\.git)\//.test(path)) continue;
    if (root && path.indexOf(root + '/') !== 0) continue;
    var rel = root ? path.slice(root.length + 1) : path;
    var data = entries[i].getBytes();
    if (data.length > SITE_MAX_FILE) continue;
    var mime = siteMime_(rel);
    if (siteIsText_(mime)) files.push({ path: rel, content: entries[i].getDataAsString() });
    else files.push({ path: rel, content: Utilities.base64Encode(data), encoding: 'base64' });
    bytes += data.length;
  }
  if (!files.length) throw new Error('Found no files in ' + repo + (root ? '/' + root : ''));

  var paths = files.map(function (f) { return f.path; });
  var framework = input.framework || detectFramework_(paths);
  var pub = sitePublish_(pid, {
    site: name, files: files, framework: framework,
    mode: input.mode || (framework === 'static' ? 'static' : 'spa')
  });

  var cfg = siteCfg_(pid, name);
  cfg.site.source = {
    type: 'github', repo: repo, branch: branch, root: root, sha: sha,
    framework: framework, files: files.length, lastSync: now_()
  };
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);

  return {
    site: pub.site, framework: framework, files: files.length, bytes: bytes,
    commit: String(sha).slice(0, 10), mode: pub.mode,
    url: 'https://gasbase.pages.dev/s/' + pid + '/'
  };
}

/* Preview channel: the same repo published to a throwaway site that lives
   24h and is reachable at ?site=pv-xxxx — production stays untouched. */
function sitePreview_(pid, input) {
  var id = 'pv-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toLowerCase();
  var res = siteGithubDeploy_(pid, {
    site: id, repo: input.repo, branch: input.branch, root: input.root,
    framework: input.framework, mode: input.mode
  });
  var cfg = siteCfg_(pid, id);
  cfg.site.preview = true;
  cfg.site.expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  hostingSave_(pid, cfg.hosting);
  return {
    site: id, files: res.files, bytes: res.bytes, framework: res.framework,
    expires: cfg.site.expires,
    url: 'https://gasbase.pages.dev/s/' + pid + '/?site=' + id
  };
}

function siteGithubSync_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var src = cfg.site.source;
  if (!src || src.type !== 'github') throw new Error('The site is not linked to a repository');
  return siteGithubDeploy_(pid, {
    site: cfg.site.name, repo: src.repo, branch: src.branch, root: src.root,
    framework: src.framework, mode: cfg.site.mode
  });
}

/* the edge fetched the repo; we only record where the bytes came from */
function siteSourceSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  if (!input.repo) { cfg.site.source = null; }
  else {
    cfg.site.source = {
      type: 'github', repo: String(input.repo).slice(0, 120),
      branch: String(input.branch || 'main').slice(0, 60),
      root: String(input.root || '').slice(0, 120),
      sha: String(input.sha || '').slice(0, 40),
      framework: String(input.framework || 'static').slice(0, 24),
      files: Number(input.files) || 0, lastSync: now_()
    };
  }
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return cfg.site.source;
}

/* ---------------- deploy history & rollback ----------------
   Publishing replaces a file with a new one and trashes the old id, so a
   snapshot only needs the previous manifest: rolling back un-trashes those
   ids. Cheap (no copies) and the trash keeps them for 30 days. */

function siteDeploysFile_(pid, name) {
  return readJson_(siteDir_(pid, name), '_deploys.json', { list: [] });
}

/* What changed between two manifests — shown per release in the console. */
function siteDiff_(m, files) {
  var prev = {};
  Object.keys((m && m.files) || {}).forEach(function (k) { prev[k] = Number(m.files[k].size || 0); });
  var added = [], changed = [], same = 0, seen = {};
  (files || []).forEach(function (f) {
    var path = sitePath_(f.path);
    seen[path] = 1;
    if (!(path in prev)) added.push(path);
    else if (prev[path] !== String(f.content === undefined ? '' : f.content).length) changed.push(path);
    else same++;
  });
  var removed = Object.keys(prev).filter(function (k) { return !seen[k]; });
  return {
    added: added.slice(0, 40), changed: changed.slice(0, 40), removed: removed.slice(0, 40),
    nAdded: added.length, nChanged: changed.length, nRemoved: removed.length, same: same
  };
}

function siteDeployRecord_(pid, name, label, diff) {
  var m = siteManifest_(pid, name);
  if (!Object.keys(m.files).length) return 0;
  var d = siteDeploysFile_(pid, name);
  var last = d.list[0];
  var recent = last && (Date.now() - new Date(last.at).getTime() < 120000);
  if (recent && !label) {
    last.files = m.files; last.at = now_();
    if (diff) last.diff = diff;
  } else {
    d.list.unshift({
      n: (d.list.length ? Number(d.list[0].n) : 0) + 1,
      at: now_(), label: label || '', files: m.files, diff: diff || null
    });
    d.list = d.list.slice(0, 12);
  }
  writeJson_(siteDir_(pid, name), '_deploys.json', d);
  return d.list[0].n;
}

function siteDeploys_(pid, name) {
  return siteDeploysFile_(pid, name).list.map(function (d) {
    var paths = Object.keys(d.files || {});
    var bytes = 0;
    paths.forEach(function (p) { bytes += Number((d.files[p] || {}).size || 0); });
    return {
      n: d.n, at: d.at, label: d.label || '', files: paths.length, bytes: bytes,
      diff: d.diff || null
    };
  });
}

function siteRollback_(pid, name, n) {
  var d = siteDeploysFile_(pid, name);
  var entry = null;
  for (var i = 0; i < d.list.length; i++) if (String(d.list[i].n) === String(n)) entry = d.list[i];
  if (!entry) throw new Error('Version not found');
  siteDeployRecord_(pid, name, 'Before rolling back');
  var cur = siteManifest_(pid, name);
  var restored = 0, missing = [];
  Object.keys(entry.files).forEach(function (p) {
    try { DRV.getFileById(entry.files[p].id).setTrashed(false); restored++; }
    catch (e) { missing.push(p); }
  });
  Object.keys(cur.files).forEach(function (p) {
    if (entry.files[p]) return;
    try { DRV.getFileById(cur.files[p].id).setTrashed(true); } catch (e) {}
  });
  siteManifestSave_(pid, name, { files: entry.files });
  return { restored: restored, missing: missing, at: entry.at };
}

function siteFolderDelete_(pid, name, prefix) {
  var m = siteManifest_(pid, name);
  var pre = sitePath_(prefix).replace(/\/+$/, '') + '/';
  var n = 0;
  Object.keys(m.files).forEach(function (p) {
    if (p.indexOf(pre) !== 0) return;
    try { DRV.getFileById(m.files[p].id).setTrashed(true); } catch (e) {}
    delete m.files[p]; n++;
  });
  if (n) { siteDeployRecord_(pid, name, 'Delete ' + pre); siteManifestSave_(pid, name, m); }
  return { deleted: n, prefix: pre };
}
