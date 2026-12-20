/**
 * gasBase API router. Every request is { action, project, ...payload }.
 * Auth: developer token | service key | anon key | user token.
 */

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.payload) {
    try { p = merge_(p, JSON.parse(p.payload)); } catch (err) {}
    delete p.payload;
  }
  if (p.site) return serveSite_(p.site, p.path || '/');
  if (!p.action && !p.table) return ui_();
  if (!p.action && p.table) p.action = 'rows';
  return reply_(function () { return dispatch_(p.action, p); });
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  var body = {};
  if (e && e.postData && e.postData.contents) {
    try { body = JSON.parse(e.postData.contents); } catch (err) { body = {}; }
  }
  /* the console posts {action, payload:{...}, token}; flatten it so handlers
     see a single object, while top-level keys still win */
  var inner = (body && body.payload && typeof body.payload === 'object') ? body.payload : {};
  var payload = merge_(merge_(p, inner), body);
  delete payload.payload;
  if (!payload.token && inner.token) payload.token = inner.token;
  if (!payload.action && payload.table) payload.action = 'rows';
  if (!payload.action) return reply_(function () { throw new Error('Missing "action"'); });
  return reply_(function () { return dispatch_(payload.action, payload); });
}

/** Dashboard entry point (google.script.run). Returns a plain object. */
function api(action, payload, token) {
  var p = merge_(payload || {}, { token: token });
  try { return { ok: true, data: dispatch_(action, p) }; }
  catch (err) { return { ok: false, error: friendlyError_(String(err && err.message ? err.message : err)) }; }
  finally { try { flushWrites_(); } catch (e) { /* keep the response */ } }
}

/** Run once from the editor. */
function setup() {
  root_();
  var info = { rootFolderUrl: root_().getUrl(), webAppUrl: ScriptApp.getService().getUrl() };
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}

/* Turn Apps Script's raw permission text into something a human can act on. */
function friendlyError_(msg) {
  var m = String(msg || '');
  if (/script\.external_request|UrlFetchApp\.fetch/i.test(m)) {
    return 'The platform needs the external services permission once, from the account owner. ' +
      'Open the console → Settings → Grant permissions, approve the screen that opens, and everything works.';
  }
  if (/Service invoked too many times|quota/i.test(m)) return 'We hit a temporary Google limit — try again shortly.';
  if (/permission|authorization|إذن|صلاحي/i.test(m) && /DriveApp|Drive/i.test(m)) {
    return 'Google still treats the old Drive grant as the active one. Open myaccount.google.com/permissions, remove gasBase access, then reload the page and approve the new grant.';
  }
  if (/Gmail|Calendar|Document|Spreadsheet|spreadsheets|documents|calendar/i.test(m) && /permission|scope|authori|denied/i.test(m)) {
    var link = (m.match(/https:\/\/script\.google\.com[^\s"']+/) ||
                m.match(/https:\/\/accounts\.google\.com[^\s"']+/) || [])[0];
    return 'This feature needs an extra permission (Sheets/Docs/Gmail/Calendar). ' +
      (link ? 'Open this link and approve once: ' + link : 'Go to Settings → Grant permissions.');
  }
  return m;
}

function reply_(fn) {
  var out;
  try { out = { ok: true, data: fn() }; }
  catch (err) { out = { ok: false, error: friendlyError_(String(err && err.message ? err.message : err)) }; }
  finally { try { flushWrites_(); } catch (e) { out = { ok: false, error: friendlyError_('Write failed: ' + e.message) }; } }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function ui_() {
  return HtmlService.createTemplateFromFile('Ui').evaluate()
    .setTitle('gasBase')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function dispatch_(action, payload) {
  var fn = HANDLERS[action];
  if (!fn) throw new Error('Unknown action: ' + action);
  var pid = payload.project || payload.projectId || null;
  // a stale id (deleted/renamed project, old localStorage) must not break the console
  if (pid) {
    try { projectGet_(pid); }
    catch (e) {
      var all = projectsAll_();
      if (all.length) pid = all[0].id;
    }
  } else {
    var only = projectsAll_();
    if (only.length === 1) pid = only[0].id;
  }
  var ctx = context_(pid, payload);
  // Anonymous edge traffic may only read published sites and health. The edge
  // deployment runs as the owner, so anything else would be an open door.
  if (ctx.role === 'none' && !PUBLIC_ACTIONS[action]) {
    throw new Error('Forbidden: ' + action + ' needs a key or a session');
  }
  CURRENT_CTX = ctx;
  try { return fn(payload, ctx, pid); } finally { CURRENT_CTX = null; }
}

/* ---------------- policy ---------------- */

/* actions that are public by design: published sites and liveness */
var PUBLIC_ACTIONS = {
  health: 1, siteServe: 1, siteEnv: 1, siteFn: 1, siteByDomain: 1, siteCronTick: 1,
  /* the login surface: these validate credentials themselves and must stay
     reachable by a caller that has no session yet */
  instance: 1, plans: 1, authInfo: 1, authz: 1, oauthProviders: 1, oauthConfig: 1,
  whoami: 1, googleSignIn: 1, devLogin: 1, devSignup: 1, devGoogle: 1, devMe: 1,
  githubStart: 1, githubCallback: 1
};

var TRUSTED_ROLES = { service: 1, dev: 1 };

function canRead_(pid, table, ctx) {
  if (TRUSTED_ROLES[ctx.role]) return true;
  var meta = tableMeta_(pid, table);
  var r = meta.read || (meta.rls === false ? 'public' : 'auth');
  if (r === 'public') return true;
  if (r === 'auth' || r === 'own') return ctx.role === 'user';
  return false;
}

function canWrite_(pid, table, ctx) {
  if (TRUSTED_ROLES[ctx.role]) return true;
  var meta = tableMeta_(pid, table);
  var w = meta.write || (meta.rls === false ? 'auth' : 'own');
  if (w === 'auth' || w === 'own') return ctx.role === 'user';
  return false;
}

/* stable identity used for row ownership */
function actorOf_(ctx) {
  if (!ctx) return 'anon';
  return ctx.uid || ctx.email || (ctx.role === 'anon' ? 'anon' : 'system');
}

/**
 * Row-level scope for the caller. read='own' restricts SELECT to the caller's
 * rows; write='own' restricts UPDATE/DELETE the same way. Trusted roles bypass.
 */
function rlsScope_(pid, table, ctx, forWrite) {
  var meta = tableMeta_(pid, table);
  var mode = forWrite ? (meta.write || 'own') : (meta.read || 'auth');
  if (mode !== 'own') return null;
  if (TRUSTED_ROLES[ctx.role]) return null;
  if (ctx.role !== 'user') throw new Error('Forbidden: this table only allows the user own rows');
  var scope = {};
  scope[meta.ownerField || OWNER_FIELD] = actorOf_(ctx);
  return scope;
}

/* merge a {field:value} scope into a where clause that may be an object or JSON */
function scopeWhere_(scope, where) {
  if (!scope) return where;
  var w = where;
  if (typeof w === 'string') { try { w = JSON.parse(w); } catch (e) { w = null; } }
  if (!w || typeof w !== 'object') return scope;
  return merge_(scope, w);
}

var CURRENT_CTX = null;

function requireProject_(pid) {
  if (!pid) throw new Error('Missing "project"');
  var p = projectGet_(pid);
  if (CURRENT_CTX && CURRENT_CTX.role === 'dev' && p.owner !== CURRENT_CTX.devId) {
    throw new Error('Forbidden: this project is not yours');
  }
  return pid;
}

/* ---------------- handlers ---------------- */

var HANDLERS = {
  /* public health probe: exercises the whole data path, touches no user data */
  health: function (p, ctx, pid) {
    /* without a project this is a cheap liveness probe; with one it runs the
       full write/read/publish round trip */
    if (!pid) return { service: 'gasBase', time: new Date().toISOString(), edge: cfConfigured_() };
    var props = props_();
    var bucket = 'HEALTH_' + Math.floor(Date.now() / 3600000);
    var n = Number(props.getProperty(bucket) || 0);
    if (n >= 30) throw new Error('Too many health checks this hour');
    props.setProperty(bucket, String(n + 1));
    var t0 = Date.now(), steps = [];
    var mark = function (l) { steps.push(l + ':' + (Date.now() - t0)); };
    var proj = projectCreate_('health-' + Date.now()); mark('project');
    try {
      tableCreate_(proj.id, 'probe', [{ name: 'v', type: 'number' }], { read: 'public', write: 'service' }); mark('table');
      rowsInsert_(proj.id, 'probe', [{ v: 1 }], 'health'); mark('insert');
      var q = rowsQuery_(proj.id, 'probe', { limit: 1 }); mark('query');
      var site = sitePut_(proj, 'default', 'index.html', '<h1>ok</h1>'); mark('publish');
      return { rows: q.total, site: site.path, ms: Date.now() - t0, steps: steps };
    } finally {
      projectDelete_(proj.id);
    }
  },
  /* instance info (public, no secrets) */
  instance: function () {
    return {
      webAppUrl: ScriptApp.getService().getUrl(),
      edge: cfConfigured_(),
      edgeHost: cfCfg_().host,
      signup: signupEnabled_()
    };
  },

  /* ---- developer auth (public) ---- */
  authInfo: function () { return { google: !!googleEmail_(), signup: signupEnabled_() }; },
  /* owner-facing: opening this URL makes Apps Script ask for the missing grant */
  authz: function () {
    var url = '';
    try { url = ScriptApp.getService().getUrl() || ''; } catch (e) {}
    var ok = true;
    try {
      UrlFetchApp.fetch('https://api.github.com/zen', { muteHttpExceptions: true });
    } catch (e) {
      if (/UrlFetchApp|permission|authorization/i.test(String((e && e.message) || e))) ok = false;
    }
    return { ok: ok, url: url, scope: 'https://www.googleapis.com/auth/script.external_request' };
  },
  whoami: function (p, ctx) { return { role: ctx.role, uid: ctx.uid || null, email: ctx.email || null, devId: ctx.devId || null }; },
  plans: function () { return { currency: 'USD', list: { free: FREE_PLAN }, note: PLANS_NOTE }; },
  oauthProviders: function () { return oauthProviders_(); },
  oauthConfig: function (p, ctx) { need_(ctx, ['service']); return oauthSet_(p); },
  googleSignIn: function (p) { return googleSignIn_(p.idToken); },
  authGoogleEdge: function (p) { return authGoogleEdge_(p); },
  edgeKeyInit: function (p) { return edgeKeyInit_(p); },
  githubStart: function () { return githubStart_(); },
  githubCallback: function (p) { return githubCallback_(p.code, p.state); },
  devLogin: function (p) { return devLogin_(p.email, p.password); },
  devSignup: function (p) { return devSignup_(p); },
  devGoogle: function (p) { return devGoogle_(p.name); },
  devMe: function (p, ctx) {
    if (ctx.role !== 'dev') throw new Error('Forbidden');
    return devProfile_(devById_(ctx.devId));
  },
  devUpdate: function (p, ctx) {
    if (ctx.role !== 'dev') throw new Error('Forbidden');
    return devUpdate_(devById_(ctx.devId), p);
  },
  devPassword: function (p, ctx) {
    if (ctx.role !== 'dev') throw new Error('Forbidden');
    return devSetPassword_(devById_(ctx.devId), p);
  },
  devLogoutEverywhere: function (p, ctx) {
    if (ctx.role !== 'dev') throw new Error('Forbidden');
    return devLogoutEverywhere_(devById_(ctx.devId));
  },
  devDeleteAccount: function (p, ctx) {
    if (ctx.role !== 'dev') throw new Error('Forbidden');
    return devDeleteAccount_(devById_(ctx.devId), p);
  },

  projects: function (p, ctx) {
    need_(ctx, ['dev']);
    var all = projectsAll_();
    return ctx.role === 'dev' ? all.filter(function (x) { return x.owner === ctx.devId; }) : all;
  },
  projectCreate: function (p, ctx) {
    need_(ctx, ['dev']);
    var owner = null;
    if (ctx.role === 'dev') {
      var dev = devFromToken_(p.token);
      devQuota_(dev);
      owner = dev.id;
    }
    return projectCreate_(p.name, owner);
  },
  projectRename: function (p, ctx, pid) { need_(ctx, ['dev']); return projectRename_(requireProject_(pid), p.name); },
  projectRotate: function (p, ctx, pid) { need_(ctx, ['dev']); return projectRotateKeys_(requireProject_(pid)); },
  projectDelete: function (p, ctx, pid) { need_(ctx, ['dev']); return projectDelete_(requireProject_(pid)); },
  projectStats: function (p, ctx, pid) { need_(ctx, ['dev']); return projectStats_(requireProject_(pid)); },
  projectUsage: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return projectUsage_(requireProject_(pid)); },
  devUsage: function (p, ctx) { need_(ctx, ['dev']); return devUsage_(ctx.devId); },
  analyticsEvent: function (p, ctx, pid) { return analyticsPush_(requireProject_(pid), p.name, p.n); },
  analytics: function (p, ctx, pid) { need_(ctx, ['dev']); return analyticsSummary_(requireProject_(pid)); },
  logError: function (p, ctx, pid) { return logPush_(requireProject_(pid), p.level, p.message, p.meta); },
  logs: function (p, ctx, pid) { need_(ctx, ['dev']); return logsList_(requireProject_(pid)); },
  logsClear: function (p, ctx, pid) { need_(ctx, ['dev']); return logsClear_(requireProject_(pid)); },
  diag: function (p, ctx, pid) {
    need_(ctx, ['dev']);
    var root = root_();
    var list = projectsAll_();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var ok = true;
      try { projectFolder_(list[i].id); } catch (e) { ok = false; }
      out.push({ id: list[i].id, name: list[i].name, folder: ok });
    }
    return { root: { id: root.getId(), name: root.getName() }, projects: out, pid: pid || null };
  },

  /* schema */
  tables: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return tablesAll_(requireProject_(pid)); },
  tableCreate: function (p, ctx, pid) {
    need_(ctx, ['dev']);
    return tableCreate_(requireProject_(pid), p.table || p.name, p.columns, p);
  },
  tableAlter: function (p, ctx, pid) { need_(ctx, ['dev']); return tableAlter_(requireProject_(pid), p.table, p); },
  tableCompact: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return tableCompact_(requireProject_(pid), p.table); },
  tableDrop: function (p, ctx, pid) { need_(ctx, ['dev']); return tableDrop_(requireProject_(pid), p.table); },
  rlsEnable: function (p, ctx, pid) {
    need_(ctx, ['dev']);
    var id = requireProject_(pid);
    var schema = schemaGet_(id);
    var changed = 0;
    Object.keys(schema.tables).forEach(function (n) {
      var t = schema.tables[n];
      t.rls = true;
      t.ownerField = t.ownerField || OWNER_FIELD;
      if (t.write === 'auth' || !t.write) t.write = 'own';
      if (!t.read) t.read = 'auth';
      changed++;
    });
    schemaSave_(id, schema);
    audit_('rls', 'project.enable', id, { tables: changed });
    return { project: id, tables: changed, rls: true };
  },

  /* rows */
  rows: function (p, ctx, pid) {
    requireProject_(pid);
    if (!canRead_(pid, p.table, ctx)) {
      var _m = tableMeta_(pid, p.table);
      throw new Error('Forbidden: cannot read "' + p.table + '" (role=' + ctx.role + ' read=' + _m.read + ' rls=' + _m.rls + ')');
    }
    var q = merge_({}, p);
    var scope = rlsScope_(pid, p.table, ctx, false);
    if (scope) q.where = scopeWhere_(scope, p.where);
    return rowsQuery_(pid, p.table, q);
  },
  rowInsert: function (p, ctx, pid) {
    requireProject_(pid);
    if (!canWrite_(pid, p.table, ctx)) throw new Error('Forbidden: cannot write "' + p.table + '"');
    return rowsInsert_(pid, p.table, p.rows !== undefined ? p.rows : p.row, actorOf_(ctx));
  },
  rowUpdate: function (p, ctx, pid) {
    requireProject_(pid);
    if (!canWrite_(pid, p.table, ctx)) throw new Error('Forbidden: cannot write "' + p.table + '"');
    var scope = rlsScope_(pid, p.table, ctx, true);
    var o = scope ? merge_({}, p, { where: scopeWhere_(scope, p.id ? null : p.where) }) : p;
    if (scope && p.id) { o.id = null; o.where = scopeWhere_(scope, { id: p.id }); }
    return rowsUpdate_(pid, p.table, o, p.patch || p.row);
  },
  rowDelete: function (p, ctx, pid) {
    requireProject_(pid);
    if (!canWrite_(pid, p.table, ctx)) throw new Error('Forbidden: cannot write "' + p.table + '"');
    var scope = rlsScope_(pid, p.table, ctx, true);
    var o = scope ? merge_({}, p, { where: scopeWhere_(scope, p.id ? null : p.where) }) : p;
    if (scope && p.id) { o.id = null; o.where = scopeWhere_(scope, { id: p.id }); }
    return rowsDelete_(pid, p.table, o);
  },
  changes: function (p, ctx, pid) {
    cachePut_('rt:' + pid, 1, 120);
    requireProject_(pid);
    need_(ctx, ['service', 'user', 'anon']);
    return eventsSince_(pid, p.since);
  },

  /* end users */
  signup: function (p, ctx, pid) { return authSignup_(requireProject_(pid), p.email, p.password, p.meta); },
  login: function (p, ctx, pid) { return authLogin_(requireProject_(pid), p.email, p.password); },
  me: function (p, ctx, pid) {
    requireProject_(pid);
    if (ctx.role !== 'user') throw new Error('Not authenticated');
    return { uid: ctx.uid, email: ctx.email };
  },
  users: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return authUsers_(requireProject_(pid)); },
  userCreate: function (p, ctx, pid) {
    need_(ctx, ['dev']);
    return authSignup_(requireProject_(pid), p.email, p.password, p.meta);
  },
  userDelete: function (p, ctx, pid) { need_(ctx, ['dev']); return authDeleteUser_(requireProject_(pid), p.id); },
  userResetCode: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return authResetCode_(requireProject_(pid), p.email); },
  userReset: function (p, ctx, pid) { return authReset_(requireProject_(pid), p.email, p.code, p.password); },
  userPassword: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return authSetPassword_(requireProject_(pid), p.id, p.password); },

  /* files */
  files: function (p, ctx, pid) { need_(ctx, ['service', 'user', 'dev']); return fileList_(requireProject_(pid), p.folder); },
  upload: function (p, ctx, pid) { need_(ctx, ['service', 'user']); return fileUpload_(requireProject_(pid), p); },
  download: function (p, ctx, pid) { need_(ctx, ['service', 'user']); return fileGet_(requireProject_(pid), p.id); },
  fileDelete: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return fileDelete_(requireProject_(pid), p.id); },
  projectExport: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return projectExport_(projectGet_(requireProject_(pid))); },
  projectImport: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return projectImport_(requireProject_(pid), p.dump); },
  sitePut: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return sitePut_(requireProject_(pid), p.site, p.path, p.html); },
  siteList: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteList_(requireProject_(pid), p.site); },
  /* published pages are public by design: the edge serves them without a key */
  siteGet: function (p, ctx, pid) { return siteGet_(requireProject_(pid), p.site, p.path); },
  siteDelete: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDelete_(requireProject_(pid), p.site, p.path); },

  /* ---- hosting v2 ---- */
  siteConfig: function (p, ctx, pid) {
    need_(ctx, ['service', 'dev']);
    var cfg = siteCfg_(requireProject_(pid), p.site);
    var s = cfg.site;
    return {
      site: s.name, mode: s.mode, entry: s.entry, fallback: s.fallback,
      framework: s.framework, source: s.source,
      env: siteEnvList_(requireProject_(pid), s.name),
      bindings: s.bindings, functions: siteFns_(requireProject_(pid), s.name),
      url: 'https://gasbase.pages.dev/s/' + requireProject_(pid) + '/'
    };
  },
  siteSettings: function (p, ctx, pid) {
    need_(ctx, ['service', 'dev']);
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
  },
  siteFiles: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFiles_(requireProject_(pid), p.site); },
  siteFilePut: function (p, ctx, pid) {
    need_(ctx, ['service', 'dev']);
    return siteFilePut_(requireProject_(pid), p.site, p.path, p.content, p.encoding);
  },
  siteFileDel: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFileDelete_(requireProject_(pid), p.site, p.path); },
  siteDeploys: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDeploys_(requireProject_(pid), p.site); },
  siteRollback: function (p, ctx, pid) { need_(ctx, ['dev']); return siteRollback_(requireProject_(pid), p.site, p.n); },
  siteFolderDelete: function (p, ctx, pid) { need_(ctx, ['dev']); return siteFolderDelete_(requireProject_(pid), p.site, p.path); },
  sitePublish: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return sitePublish_(requireProject_(pid), p); },
  siteEnvSet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteEnvSet_(requireProject_(pid), p); },
  siteEnvDel: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteEnvDelete_(requireProject_(pid), p); },
  siteBindingSet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteBindingSet_(requireProject_(pid), p); },
  siteBindingDel: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteBindingDelete_(requireProject_(pid), p); },
  siteFnPut: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFnPut_(requireProject_(pid), p); },
  siteFnGet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFnGet_(requireProject_(pid), p); },
  siteFnDel: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFnDelete_(requireProject_(pid), p); },
  siteFnRun: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFnInvoke_(requireProject_(pid), p); },
  siteSourceSet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteSourceSet_(requireProject_(pid), p); },
  /* GitHub push webhook: secret lives server-side, the signature is the auth */
  siteHookGet: function (p, ctx, pid) { need_(ctx, ['dev']); return siteHookGet_(requireProject_(pid), p); },
  siteHookSet: function (p, ctx, pid) { need_(ctx, ['dev']); return siteHookSet_(requireProject_(pid), p); },
  siteHookVerify: function (p, ctx, pid) { return siteHookVerify_(requireProject_(pid), p); },
  siteHookPublish: function (p, ctx, pid) { return siteHookPublish_(requireProject_(pid), p); },
  siteGithubPreview: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubPreview_(requireProject_(pid), p); },
  siteGithubConnect: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubConnect_(requireProject_(pid), p); },
  siteGithubStatus: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubStatus_(requireProject_(pid)); },
  siteGithubDisconnect: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubDisconnect_(requireProject_(pid)); },
  siteGithubRepos: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubRepos_(requireProject_(pid), p); },
  siteGithubBranches: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubBranches_(requireProject_(pid), p); },
  siteDomainGet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDomainGet_(requireProject_(pid), p); },
  siteDomainSet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDomainSet_(requireProject_(pid), p); },
  siteDomainAttach: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDomainAttach_(requireProject_(pid), p); },
  siteDomainDetach: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDomainDetach_(requireProject_(pid), p); },
  siteRateSet: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteRateSet_(requireProject_(pid), p); },
  siteDomainVerify: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteDomainVerify_(requireProject_(pid), p); },
  siteGithubDeploy: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubDeploy_(requireProject_(pid), p); },
  siteFnCron: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteFnCronSet_(requireProject_(pid), p); },
  siteCronTick: function (p) { return { ran: gasbaseCronTick() }; },
  sitePreview: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return sitePreview_(requireProject_(pid), p); },
  siteGithubSync: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return siteGithubSync_(requireProject_(pid), p); },
  siteGithubToken: function (p, ctx) { need_(ctx, ['service']); return siteGithubTokenSet_(p.pat || p.value); },
  /* the edge asks for one URL and gets bytes, mime, cache hints or a function */
  siteServe: function (p, ctx, pid) { return siteServe_(requireProject_(pid), p.site, p.path); },
  /* public site API: the stored code runs, never caller-supplied code */
  siteEnv: function (p, ctx, pid) { return sitePublicEnv_(requireProject_(pid), p.site); },
  siteByDomain: function (p) { return siteByDomain_(p); },
  siteFn: function (p, ctx, pid) {
    return siteFnInvoke_(requireProject_(pid), { site: p.site, name: p.name || 'fetch', req: p.req || {} });
  },
  agentManifest: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return agentManifest_(projectGet_(requireProject_(pid))); },
  fileShare: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return fileShare_(requireProject_(pid), p.id, p); },

  /* google services */
  sendEmail: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return svcSendEmail_(requireProject_(pid), p); },
  createEvent: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return svcCreateEvent_(requireProject_(pid), p); },
  createDoc: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return svcCreateDoc_(requireProject_(pid), p); },
  sheetAppend: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return svcSheetAppend_(requireProject_(pid), p); },
  sheetRead: function (p, ctx, pid) { need_(ctx, ['service', 'dev']); return svcSheetRead_(requireProject_(pid), p); },

  /* ---- SQL ---- */
  sql: function (p, ctx, pid) {
    requireProject_(pid);
    var script = p.sql || p.query || p.statement;
    if (!script) throw new Error('Missing "sql"');
    var statements = sqlSplit_(script);
    if (!statements.length) throw new Error('Empty SQL statement');
    if (statements.length === 1) return sqlRun_(pid, statements[0], ctx);
    var results = statements.map(function (one) { return sqlRun_(pid, one, ctx); });
    return { statements: results, count: results.length };
  },

  /* ---- S3-like object storage ---- */
  s3BucketCreate: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return s3BucketCreate_(requireProject_(pid), p.bucket || p.name, p); },
  s3Buckets: function (p, ctx, pid) { need_(ctx, ['dev', 'service', 'user', 'anon']); return s3Buckets_(requireProject_(pid)); },
  s3BucketDelete: function (p, ctx, pid) { need_(ctx, ['dev']); return s3BucketDelete_(requireProject_(pid), p.bucket || p.name); },
  s3Put: function (p, ctx, pid) { need_(ctx, ['dev', 'service', 'user']); return s3Put_(requireProject_(pid), p); },
  s3Get: function (p, ctx, pid) {
    var id = requireProject_(pid);
    if (p.sig) { s3Verify_(id, p); return s3Get_(id, p); }
    need_(ctx, ['dev', 'service', 'user', 'anon']);
    return s3Get_(id, p);
  },
  s3Head: function (p, ctx, pid) { need_(ctx, ['dev', 'service', 'user', 'anon']); return s3Head_(requireProject_(pid), p); },
  s3List: function (p, ctx, pid) { need_(ctx, ['dev', 'service', 'user', 'anon']); return s3List_(requireProject_(pid), p); },
  s3Delete: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return s3Delete_(requireProject_(pid), p); },
  s3Copy: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return s3Copy_(requireProject_(pid), p); },
  s3Presign: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return s3Presign_(requireProject_(pid), p); },
  s3Verify: function (p, ctx, pid) { return s3Verify_(requireProject_(pid), p); },
  s3Stat: function (p, ctx, pid) { need_(ctx, ['dev', 'service']); return s3Stat_(requireProject_(pid)); },

  /* ---- real-time ---- */
  rtChanges: function (p, ctx, pid) { requireProject_(pid); return rtChanges_(pid, p, ctx); },
  rtPoll: function (p, ctx, pid) { requireProject_(pid); return rtPoll_(pid, p, ctx); },
  rtSnapshot: function (p, ctx, pid) { requireProject_(pid); return rtSnapshot_(pid, p, ctx); },
  rtHistory: function (p, ctx, pid) { requireProject_(pid); return rtHistory_(pid, p, ctx); }
};
