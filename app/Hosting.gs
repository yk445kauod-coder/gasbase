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
  if (parts.indexOf('..') >= 0) throw new Error('مسار غير صالح');
  if (!parts.length) parts = ['index.html'];
  p = parts.join('/');
  if (p.length > 240) throw new Error('المسار طويل جدًا');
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

function siteFilePut_(pid, name, path, content, encoding) {
  var cfg = siteCfg_(pid, name);
  var p = sitePath_(path);
  var mime = siteMime_(p);
  var blob;
  if (encoding === 'base64') {
    var bytes = Utilities.base64Decode(String(content || ''));
    if (bytes.length > SITE_MAX_FILE) throw new Error('الملف أكبر من 20MB');
    blob = Utilities.newBlob(bytes, mime, p.split('/').pop());
  } else {
    var text = String(content === undefined || content === null ? '' : content);
    if (text.length > SITE_MAX_FILE) throw new Error('الملف أكبر من 20MB');
    blob = Utilities.newBlob(text, mime, p.split('/').pop());
  }

  var m = siteManifest_(pid, name);
  if (!m.files[p] && Object.keys(m.files).length >= SITE_MAX_FILES) {
    throw new Error('الموقع وصل الحد الأقصى (' + SITE_MAX_FILES + ' ملف)');
  }

  var folder = siteParentFolder_(pid, name, p, true);
  var base = p.split('/').pop();
  var file = fileIn_(folder, base, null);
  if (file) file.setContent(blob);
  else file = fileIn_(folder, base, function () { return folder.createFile(blob); });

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
  if (!Array.isArray(files) || !files.length) throw new Error('لا ملفات للنشر');
  var cfg = siteCfg_(pid, name);
  var m = siteManifest_(pid, name);
  siteDeployRecord_(pid, name, input.label || '');
  var written = 0, bytes = 0;
  files.forEach(function (f) {
    var p = sitePath_(f.path);
    var mime = siteMime_(p);
    var blob = f.encoding === 'base64'
      ? Utilities.newBlob(Utilities.base64Decode(String(f.content || '')), mime, p.split('/').pop())
      : Utilities.newBlob(String(f.content === undefined ? '' : f.content), mime, p.split('/').pop());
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
  return { site: cfg.site.name, written: written, bytes: bytes, mode: cfg.site.mode };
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
  if (!/^[A-Z][A-Z0-9_]{0,48}$/.test(key)) throw new Error('المفتاح بحروف كبيرة وأرقام فقط (مثل API_URL)');
  var value = String(input.value === undefined ? '' : input.value);
  if (value.length > 8000) throw new Error('القيمة طويلة جدًا');
  cfg.site.env[key] = { value: value, secret: input.secret !== false, updated: now_() };
  cfg.site.updated = now_();
  hostingSave_(pid, cfg.hosting);
  return siteEnvList_(pid, cfg.site.name);
}

function siteEnvDelete_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  delete cfg.site.env[String(input.key || '')];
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

function siteBindings_(pid, name) {
  return siteCfg_(pid, name).site.bindings;
}

function siteBindingSet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var b = {
    name: String(input.name || '').trim().toUpperCase(),
    type: String(input.type || 'table')
  };
  if (!/^[A-Z][A-Z0-9_]{0,24}$/.test(b.name)) throw new Error('اسم الربط بحروف كبيرة (مثل DB)');
  if (['table', 'files', 'secret'].indexOf(b.type) < 0) throw new Error('نوع غير مدعوم');
  if (b.type === 'table') {
    var t = String(input.table || '').trim();
    if (!schemaGet_(pid).tables[t]) throw new Error('الجدول غير موجود: ' + t);
    b.table = t;
  } else if (b.type === 'files') {
    b.folder = String(input.folder || '').trim().slice(0, 80);
  } else {
    var key = String(input.key || '').trim();
    if (!cfg.site.env[key]) throw new Error('المتغير غير موجود: ' + key);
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

function siteFnPut_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var name = String(input.name || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!name) throw new Error('اسم الدالة مطلوب');
  var raw = String(input.code || '');
  if (!raw.trim()) throw new Error('الكود فارغ');
  var fixed = stripAsync_(raw);
  var code = fixed.code;
  if (code.length > SITE_MAX_FN) throw new Error('الكود أكبر من 60KB');
  try {
    new Function('req', 'env', 'mb', code);
  } catch (e) {
    throw new Error('خطأ في الكود: ' + String(e && e.message ? e.message : e));
  }
  var prev = cfg.site.functions[name] || {};
  cfg.site.functions[name] = { code: code, updated: now_(), runs: prev.runs || 0, stripped: fixed.removed };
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
    return { name: n, bytes: (f.code || '').length, updated: f.updated, runs: f.runs || 0 };
  });
}

function siteFnGet_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var f = cfg.site.functions[String(input.name || '')];
  if (!f) throw new Error('الدالة غير موجودة');
  return { name: String(input.name), code: f.code, updated: f.updated, runs: f.runs || 0 };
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

function siteFnEnv_(pid, site) {
  var env = {};
  site.bindings.forEach(function (b) {
    if (b.type === 'table') env[b.name] = siteTableBinding_(pid, b.table);
    else if (b.type === 'files') env[b.name] = siteFilesBinding_(pid, b.folder);
    else if (b.type === 'secret') env[b.name] = String((site.env[b.key] || {}).value || '');
  });
  env.ENV = {};
  Object.keys(site.env).forEach(function (k) { env.ENV[k] = site.env[k].value; });
  return env;
}

/**
 * Runs one function synchronously. The code receives (req, env, mb) and may
 * return a string, or {status, body, headers, type}.
 */
function siteFnInvoke_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var name = String(input.name || 'fetch');
  var rec = cfg.site.functions[name];
  if (!rec) throw new Error('الدالة غير موجودة: ' + name);

  var req = input.req || {};
  var logs = [];
  var started = Date.now();
  var mb = {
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
          throw new Error('محتاج تفويض خارجي مرة واحدة: افتح المحرر ووافق على الصلاحيات، وبعدها mb.fetch هيشتغل.');
        }
        throw e;
      }
    },
    env: cfg.site.env,
    project: pid,
    site: cfg.site.name,
    now: now_()
  };

  var out;
  /* agents usually write `function fetch(req, env, mb) {…}`; run it when the
     body only declares it, and keep the expression style working too */
  var cands = [name, name.replace(/[^A-Za-z0-9_$]/g, '_'), 'fetch', 'handler', 'main', 'run'];
  var seen = {};
  var invoke = '';
  cands.forEach(function (c) {
    if (!/^[A-Za-z_$][\w$]*$/.test(c) || seen[c]) return;
    seen[c] = 1;
    invoke += '\n;if (typeof ' + c + " === 'function') return " + c + '(req, env, mb);';
  });
  try {
    var fn = new Function('req', 'env', 'mb', rec.code + invoke);
    out = fn(req, env_(pid, cfg.site), mb);
  } catch (err) {
    var msg = String(err && err.message ? err.message : err);
    return {
      status: 500, type: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: msg, function: name, logs: logs }),
      logs: logs, ms: Date.now() - started
    };
  }
  if (out && typeof out.then === 'function') {
    return {
      status: 500, type: 'application/json; charset=utf-8',
      body: JSON.stringify({
        error: 'الدالة رجّعت Promise. Apps Script مفيهاش await — استخدم mb.fetch / mb.db المتزامنة، أو شيل async.',
        function: name
      }),
      logs: logs, ms: Date.now() - started
    };
  }

  cfg.site.functions[name].runs = (cfg.site.functions[name].runs || 0) + 1;
  cfg.site.functions[name].lastRun = now_();
  hostingSave_(pid, cfg.hosting);

  var res = normalizeFnResult_(out);
  res.logs = logs;
  res.ms = Date.now() - started;
  res.function = name;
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
  if (parts.length !== 3 || parts[0] !== 'mb1') throw new Error('توكن نشر غير صالح');
  var mac = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[1], secret));
  if (mac !== parts[2]) throw new Error('توكن نشر غير صالح');
  var obj = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString());
  if (!obj.e || Date.parse(obj.e) < Date.now()) throw new Error('انتهت صلاحية التوكن — أعد الإرسال');
  return obj;
}

/* Step 1 of a push: verify GitHub's HMAC and hand the edge a short-lived
   publish token. No network calls here, so it works with the webapp scopes. */
function siteHookVerify_(pid, input) {
  var cfg = siteCfg_(pid, input.site || 'default');
  var h = cfg.site.hook || {};
  if (!h.secret) throw new Error('الـwebhook مش متفعل — افتح اللوحة ودوس توليد سر');
  if (h.enabled === false) throw new Error('الـwebhook متوقف من اللوحة');
  var raw = String(input.body || '');
  if (!raw) throw new Error('body فاضي');
  var sig = String(input.sig || '').replace(/^sha256=/i, '').toLowerCase();
  if (!sig) throw new Error('مفيش توقيع X-Hub-Signature-256');
  var hex = Utilities.computeHmacSha256Signature(raw, h.secret).map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
  if (hex !== sig) throw new Error('توقيع غير صحيح');

  var data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('JSON غير صالح'); }
  var ev = String(input.event || '');
  if (ev && ev !== 'push') return { skipped: 'event:' + ev };
  if (data.deleted) return { skipped: 'branch deleted' };

  var repo = String(((data.repository || {}).full_name) || h.repo || '');
  if (h.repo && repo !== h.repo) throw new Error('ريبو مختلف: ' + repo);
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
  if (!h.secret) throw new Error('الـwebhook مش متفعل');
  var claim = hookCheck_(h.secret, input.token);
  if (claim.p !== pid || claim.s !== cfg.site.name) throw new Error('توكن لمشروع تاني');
  var files = input.files || [];
  if (!Array.isArray(files) || !files.length) throw new Error('مفيش ملفات للنشر');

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

function githubToken_() {
  return String(props_().getProperty('GITHUB_TOKEN') || '');
}

function siteGithubTokenSet_(token) {
  props_().setProperty('GITHUB_TOKEN', String(token || ''));
  return { set: !!token };
}

function ghFetch_(url, accept) {
  var headers = { 'User-Agent': 'gasBase', 'Accept': accept || 'application/vnd.github+json' };
  var tok = githubToken_();
  if (tok) headers['Authorization'] = 'Bearer ' + tok;
  var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true, followRedirects: true });
  var code = res.getResponseCode();
  if (code >= 400) {
    var body = res.getContentText().slice(0, 200);
    throw new Error('GitHub ' + code + ': ' + body);
  }
  return res;
}

function siteGithubPreview_(input) {
  var repo = String(input.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('صيغة المستودع owner/repo');
  var branch = String(input.branch || 'main');
  var root = String(input.root || '').replace(/^\/+|\/+$/g, '');
  var res = ghFetch_('https://api.github.com/repos/' + repo + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1');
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
  var repo = String(input.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('صيغة المستودع owner/repo');
  var branch = String(input.branch || 'main');
  var root = String(input.root || '').replace(/^\/+|\/+$/g, '');
  var name = siteKey_(input.site || 'default');
  var cap = Math.min(Number(input.limit) || 300, SITE_MAX_FILES);

  var treeRes = ghFetch_('https://api.github.com/repos/' + repo + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1');
  var parsed = JSON.parse(treeRes.getContentText());
  var sha = parsed.sha || '';
  var tree = parsed.tree || [];

  var blobs = tree.filter(function (n) {
    return n.type === 'blob' && (!root || n.path.indexOf(root + '/') === 0) &&
      !/(^|\/)(node_modules|\.git)\//.test(n.path) && n.size <= SITE_MAX_FILE;
  });
  if (!blobs.length) throw new Error('لم أجد ملفات في ' + repo + '/' + root);
  if (blobs.length > cap) blobs = blobs.slice(0, cap);

  var files = [];
  var bytes = 0;
  blobs.forEach(function (n) {
    var rel = root ? n.path.slice(root.length + 1) : n.path;
    var raw = ghFetch_('https://raw.githubusercontent.com/' + repo + '/' + encodeURIComponent(branch) + '/' + n.path.split('/').map(encodeURIComponent).join('/'), '*/*');
    var blob = raw.getBlob();
    var mime = siteMime_(rel);
    if (siteIsText_(mime)) files.push({ path: rel, content: blob.getDataAsString() });
    else files.push({ path: rel, content: Utilities.base64Encode(blob.getBytes()), encoding: 'base64' });
    bytes += n.size;
  });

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
    commit: sha.slice(0, 10), mode: pub.mode,
    url: 'https://gasbase.pages.dev/s/' + pid + '/'
  };
}

function siteGithubSync_(pid, input) {
  var cfg = siteCfg_(pid, input.site);
  var src = cfg.site.source;
  if (!src || src.type !== 'github') throw new Error('الموقع غير مرتبط بمستودع');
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

function siteDeployRecord_(pid, name, label) {
  var m = siteManifest_(pid, name);
  if (!Object.keys(m.files).length) return 0;
  var d = siteDeploysFile_(pid, name);
  var last = d.list[0];
  var recent = last && (Date.now() - new Date(last.at).getTime() < 120000);
  if (recent && !label) {
    last.files = m.files; last.at = now_();
  } else {
    d.list.unshift({
      n: (d.list.length ? Number(d.list[0].n) : 0) + 1,
      at: now_(), label: label || '', files: m.files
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
    return { n: d.n, at: d.at, label: d.label || '', files: paths.length, bytes: bytes };
  });
}

function siteRollback_(pid, name, n) {
  var d = siteDeploysFile_(pid, name);
  var entry = null;
  for (var i = 0; i < d.list.length; i++) if (String(d.list[i].n) === String(n)) entry = d.list[i];
  if (!entry) throw new Error('نسخة غير موجودة');
  siteDeployRecord_(pid, name, 'قبل الرجوع');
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
  if (n) { siteDeployRecord_(pid, name, 'حذف ' + pre); siteManifestSave_(pid, name, m); }
  return { deleted: n, prefix: pre };
}
