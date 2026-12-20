/**
 * Static hosting on Drive. Each project publishes pages served from its
 * sites/ folder at ?site=<projectId>&path=<file>.
 */

function siteName_(path) {
  var n = String(path || '').replace(/^\/+/, '');
  if (!n) n = 'index.html';
  if (n.indexOf('.') < 0) n += '.html';
  return n.replace(/\.\./g, '').slice(0, 120);
}

/* callers pass either a project id or a project object */
function sitePid_(proj) { return typeof proj === 'string' ? proj : (proj && proj.id); }

function siteUrl_(proj, name) {
  return 'https://gasbase.pages.dev/s/' + sitePid_(proj) + '/' + encodeURIComponent(name);
}

function siteFolder_(proj, site, create) {
  var root = sub_(projectFolder_(sitePid_(proj)), 'sites');
  var name = String(site || 'default').replace(/[^a-z0-9_-]+/gi, '');
  if (create === false) {
    var k = 'd:' + root.getId() + ':' + name;
    var id = cacheGet_(k) || idxGet_(k);
    if (!id) return null;
    try { return DRV.getFolderById(id); } catch (e) { return null; }
  }
  return dirIn_(root, name);
}

function sitePut_(proj, site, path, html) {
  if (!html) throw new Error('html is required');
  var folder = siteFolder_(proj, site, true);
  var name = siteName_(path);
  var file = fileIn_(folder, name, null);
  if (file) file.setContent(String(html));
  else file = fileIn_(folder, name, function () { return folder.createFile(name, String(html), 'text/html'); });
  return { path: name, bytes: String(html).length, url: siteUrl_(proj, name),
           gasUrl: ScriptApp.getService().getUrl() + '?site=' + sitePid_(proj) + '&path=' + encodeURIComponent(name) };
}

function siteList_(proj, site) {
  var folder = siteFolder_(proj, site, false);
  if (!folder) return [];
  var out = [];
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    out.push({ path: f.getName(), size: f.getSize(), updated: f.getLastUpdated().toISOString(),
      url: siteUrl_(proj, f.getName()) });
  }
  return out;
}

function siteDelete_(proj, site, path) {
  var folder = siteFolder_(proj, site, false);
  if (!folder) return { deleted: 0 };
  var file = fileIn_(folder, siteName_(path), null);
  if (file) { file.setTrashed(true); return { deleted: 1 }; }
  return { deleted: 0 };
}

/* the edge asks for one published page and serves it from its own domain */
function siteGet_(proj, site, path) {
  var folder = siteFolder_(proj, site, false);
  var name = siteName_(path);
  if (!folder) throw new Error('Page not found: ' + name);
  var f = fileIn_(folder, name, null);
  if (!f) throw new Error('Page not found: ' + name);
  return { path: name, html: f.getBlob().getDataAsString(), bytes: f.getSize(),
           updated: f.getLastUpdated().toISOString() };
}

function serveSite_(pid, path) {
  var page;
  try {
    var proj = projectGet_(pid);
    var folder = siteFolder_(proj, 'default', false);
    var name = siteName_(path);
    if (folder) {
      var f = fileIn_(folder, name, null);
      if (f) page = f.getBlob().getDataAsString();
    }
    if (!page) page = notFoundPage_(name);
  } catch (err) {
    page = notFoundPage_(String(err && err.message ? err.message : err));
  }
  return HtmlService.createHtmlOutput(page)
    .setTitle('gasBase site')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function notFoundPage_(detail) {
  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
    '<title>404</title><style>body{margin:0;height:100vh;display:grid;place-items:center;' +
    'font-family:system-ui,sans-serif;background:#FBFAF6;color:#202124;text-align:center}' +
    'code{font-family:ui-monospace,monospace;background:#F6F3EC;padding:2px 6px;border-radius:5px}</style></head>' +
    '<body><div><div style="font-size:42px;font-weight:800">404</div>' +
    '<p style="color:#7A7367">Page not found — <code>' + String(detail || '') + '</code></p>' +
    '<p style="color:#A8A197;font-size:12px">gasBase static hosting</p></div></body></html>';
}

function siteConfigView_(pid, p) {
  need_(ctx, ROLES_DEV_SERVICE);
  var cfg = siteCfg_(requireProject_(pid), p.site);
  var s = cfg.site;
  return {
    site: s.name, mode: s.mode, entry: s.entry, fallback: s.fallback,
    framework: s.framework, source: s.source,
    env: siteEnvList_(requireProject_(pid), s.name),
    bindings: s.bindings, functions: siteFns_(requireProject_(pid), s.name),
    url: 'https://gasbase.pages.dev/s/' + requireProject_(pid) + '/'
  };
}

function siteSettingsUpdate_(pid, p) {
  need_(ctx, ROLES_DEV_SERVICE);
  var cfg = siteCfg_(requireProject_(pid), p.site);
  if (p.mode) {
    if (!SITE_MODES[p.mode]) throw new Error('Unsupported mode');
    cfg.site.mode = p.mode;
  }
  if (p.entry) cfg.site.entry = sitePath_(p.entry);
  if (p.fallback) cfg.site.fallback = sitePath_(p.fallback);
  if (p.framework) cfg.site.framework = String(p.framework).slice(0, 24);
  cfg.site.updated = now_();
  hostingSave_(requireProject_(pid), cfg.hosting);
  return { mode: cfg.site.mode, entry: cfg.site.entry, fallback: cfg.site.fallback, framework: cfg.site.framework };
}
