/**
 * gasBase control plane: developers (tenants), plans, quotas, edge routing.
 * Developers are created by signup; each one only reaches
 * the projects they own.
 */

/* gasBase is free and community-funded: one plan, no tiers, no invoices.
   The numbers below are fair-use guards for the shared Apps Script / Drive
   quota — they are not a paywall. */
var FREE_PLAN = {
  label: 'Community', price: 0, yearly: 0,
  projects: 20, rows: 200000, storageMb: 500, domains: 1, driveGb: 15,
  features: ['20 projects', '200,000 rows per project', '500 MB per project (shared with your Drive)',
             'MCP tools for agents', 'RLS on by default', 'Custom domains',
             'Free forever — no plans, no invoices']
};

/* legacy plan names keep resolving so existing developers are never locked out */
var PLANS = { free: FREE_PLAN, community: FREE_PLAN, starter: FREE_PLAN, pro: FREE_PLAN, scale: FREE_PLAN };

var PLANS_NOTE = 'gasBase is completely free and open source. The limits protect the shared Google quota, not a paywall.';

function platformDefault_() {
  return { version: 1, developers: [], audit: [] };
}

function platform_() {
  var p = readJson_(root_(), 'platform.json', platformDefault_());
  if (!p.developers) p.developers = [];
  if (!p.audit) p.audit = [];
  return p;
}

function platformSave_(p) {
  p.audit = (p.audit || []).slice(-200);
  writeJson_(root_(), 'platform.json', p);
  return p;
}

function audit_(actor, action, target, meta) {
  var p = platform_();
  p.audit.push({ at: now_(), actor: actor || 'system', action: action, target: target || '', meta: meta || {} });
  platformSave_(p);
}

function planOf_(dev) {
  var p = PLANS && PLANS[dev && dev.plan];
  if (p && p.projects !== undefined) return p;
  return FREE_PLAN;
}

function devPublic_(dev) {
  return {
    id: dev.id, name: dev.name, email: dev.email, plan: dev.plan, status: dev.status,
    createdAt: dev.createdAt, slug: dev.slug || '', domain: dev.domain || '',
    hasPassword: !!dev.pw, sessionsAt: dev.sessAt || 0,
    limits: planOf_(dev)
  };
}

function devFind_(p, key) {
  for (var i = 0; i < p.developers.length; i++) {
    var d = p.developers[i];
    if (d.id === key || String(d.email).toLowerCase() === String(key).toLowerCase()) return d;
  }
  return null;
}

function devCreate_(input) {
  var name = String(input.name || '').trim();
  var email = String(input.email || '').trim().toLowerCase();
  var plan = PLANS[input.plan] ? input.plan : 'free';
  if (!name) throw new Error('Developer name is required');
  if (!isEmail_(email)) throw new Error('Invalid email');
  if (String(input.password || '').length < 8) throw new Error('Password must be at least 8 characters');

  var p = platform_();
  if (devFind_(p, email)) throw new Error('This email is already registered');

  var salt = uuid_();
  var dev = {
    id: 'd' + uuid_().replace(/-/g, '').slice(0, 10),
    name: name, email: email, plan: plan, status: 'active', createdAt: now_(),
    pw: { salt: salt, hash: hashPw_(input.password, salt) },
    via: input.via || 'password',
    slug: slug_(input.slug || name) || ('dev' + Date.now().toString(36)),
    domain: '', projects: []
  };
  p.developers.push(dev);
  platformSave_(p);
  try { projectCreate_(dev.name + ' app', dev.id); } catch (e) {}
  return devPublic_(dev);
}

function devCheck_(email, password) {
  var p = platform_();
  var dev = devFind_(p, email);
  if (!dev) throw new Error('Invalid credentials');
  if (dev.status !== 'active') throw new Error('Account suspended — contact support');
  if (dev.via === 'google') throw new Error('This account was created with Google — sign in with Continue with Google');
  if (hashPw_(password, dev.pw.salt) !== dev.pw.hash) throw new Error('Invalid credentials');
  return dev;
}

function devToken_(dev) {
  return sign_({
    role: 'dev', devId: dev.id, s: dev.sessAt || 0, exp: Date.now() + 7 * 86400000
  }, secret_());
}

function devLogin_(email, password) {
  var dev = devCheck_(email, password);
  return { token: devToken_(dev), developer: devPublic_(dev), role: 'dev' };
}

function devFromToken_(token) {
  var m = verify_(token, secret_());
  if (!m || m.role !== 'dev') return null;
  if (m.exp && m.exp < Date.now()) return null;
  var p = platform_();
  for (var i = 0; i < p.developers.length; i++) {
    var d = p.developers[i];
    if (d.id === m.devId) {
      if (d.status !== 'active') return null;
      // bumping sessAt (password change, logout everywhere) retires every old token
      if ((d.sessAt || 0) !== (m.s || 0)) return null;
      return d;
    }
  }
  return null;
}

/* Takes the developer object; only what the quota check needs. */
function devUsageQuota_(dev) {
  var list = projectsAll_().filter(function (x) { return x.owner === dev.id; });
  var rows = 0;
  list.forEach(function (pr) {
    try {
      var schema = schemaGet_(pr.id);
      Object.keys(schema.tables || {}).forEach(function (t) {
        rows += tableRows_(pr.id, t).length;
      });
    } catch (e) {}
  });
  return { projects: list.length, rows: rows, limits: planOf_(dev) };
}

function devQuota_(dev) {
  var used = devUsageQuota_(dev);
  var lim = planOf_(dev);
  if (used.projects >= lim.projects) {
    throw new Error('You reached the project limit of your plan ' + lim.label + ' (' + lim.projects + ')');
  }
  return used;
}

function cfCfg_() {
  var s = props_();
  return {
    account: s.getProperty('CF_ACCOUNT') || '',
    token: s.getProperty('CF_TOKEN') || '',
    namespace: s.getProperty('CF_NAMESPACE') || '',
    host: s.getProperty('CF_HOST') || ''
  };
}

function cfConfigured_() {
  var c = cfCfg_();
  return !!(c.account && c.token && c.namespace);
}



function signupEnabled_() {
  return props_().getProperty('SIGNUP') !== 'off';
}

function devSignup_(input) {
  if (!signupEnabled_()) throw new Error('Signups are closed — contact us to open an account');
  var dev = devCreate_(input);
  return { token: devToken_(devFind_(platform_(), dev.id)), developer: dev, role: 'dev' };
}

function googleEmail_() {
  var email = '';
  try { email = String(Session.getActiveUser().getEmail() || ''); } catch (e) {}
  if (email) return email;
  /* the web app runs as the owner, so an anonymous visitor has no active user */
  try { return String(Session.getEffectiveUser().getEmail() || ''); } catch (e) { return ''; }
}

function devGoogle_(name) {
  var email = googleEmail_();
  if (!email) throw new Error('We could not read the Google account — use email and password');
  var p = platform_();
  var dev = devFind_(p, email);
  if (!dev) {
    if (!signupEnabled_()) throw new Error('No account with this email — sign up first');
    devCreate_({ name: name || email.split('@')[0], email: email, password: uuid_(), plan: 'free', via: 'google' });
    dev = devFind_(platform_(), email);
  }
  if (!dev) throw new Error('Could not create the account');
  if (dev.status !== 'active') throw new Error('Account suspended — contact support');
  return { token: devToken_(dev), developer: devPublic_(dev), role: 'dev' };
}


/* ---------------- profile & account ---------------- */

function devById_(id) {
  var p = platform_();
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === id) return p.developers[i];
  throw new Error('Account not found');
}

function devProfile_(dev) {
  var usage = devUsageStats_(dev.id);
  var projects = projectsAll_().filter(function (x) { return x.owner === dev.id; });
  var tables = 0;
  projects.forEach(function (pr) {
    try { tables += Object.keys(schemaGet_(pr.id).tables || {}).length; } catch (e) {}
  });
  return {
    developer: devPublic_(dev),
    usage: { projects: usage.projects, rows: usage.rows, tables: tables, files: usage.files, bytes: usage.bytes },
    limits: planOf_(dev)
  };
}

function devUpdate_(dev, input) {
  var name = String(input.name || '').trim();
  var email = String(input.email || '').trim().toLowerCase();
  if (name.length < 2) throw new Error('Name is too short');
  if (!isEmail_(email)) throw new Error('Invalid email');

  var p = platform_();
  var clash = devFind_(p, email);
  if (clash && clash.id !== dev.id) throw new Error('This email is already registered');
  for (var i = 0; i < p.developers.length; i++) {
    if (p.developers[i].id === dev.id) {
      p.developers[i].name = name;
      p.developers[i].email = email;
      p.developers[i].updatedAt = now_();
      platformSave_(p);
      return devProfile_(p.developers[i]);
    }
  }
  throw new Error('Account not found');
}

function devSetPassword_(dev, input) {
  var next = String(input.next || '');
  if (next.length < 8) throw new Error('The new password must be at least 8 characters');
  if (next !== String(input.confirm || next)) throw new Error('Password confirmation does not match');

  var p = platform_();
  var rec = null;
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === dev.id) rec = p.developers[i];
  if (!rec) throw new Error('Account not found');

  if (rec.pw) {
    if (rec.via !== 'google' && hashPw_(String(input.current || ''), rec.pw.salt) !== rec.pw.hash) {
      throw new Error('Current password is incorrect');
    }
  }
  var salt = uuid_();
  rec.pw = { salt: salt, hash: hashPw_(next, salt) }; rec.via = 'password';
  rec.sessAt = Date.now();
  rec.updatedAt = now_();
  platformSave_(p);
  return { token: devToken_(rec), profile: devProfile_(rec), note: 'Password updated' };
}

function devLogoutEverywhere_(dev) {
  var p = platform_();
  for (var i = 0; i < p.developers.length; i++) {
    if (p.developers[i].id === dev.id) {
      p.developers[i].sessAt = Date.now();
      platformSave_(p);
      return { ok: true, note: 'All sessions ended' };
    }
  }
  throw new Error('Account not found');
}

function devDeleteAccount_(dev, input) {
  var p = platform_();
  var idx = -1;
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === dev.id) idx = i;
  if (idx < 0) throw new Error('Account not found');
  var rec = p.developers[idx];

  if (rec.pw) {
    if (hashPw_(String(input.password || ''), rec.pw.salt) !== rec.pw.hash) {
      throw new Error('Incorrect password');
    }
  }
  if (String(input.confirm || '').trim().toLowerCase() !== String(rec.email).toLowerCase()) {
    throw new Error('Type the account email to confirm');
  }

  var owned = projectsAll_().filter(function (x) { return x.owner === dev.id; });
  owned.forEach(function (pr) { try { projectDelete_(pr.id); } catch (e) {} });
  p.developers.splice(idx, 1);
  platformSave_(p);
  return { ok: true, deletedProjects: owned.length };
}

function healthProbe_(pid, p) {
  /* Cheap by default: no Drive, no UrlFetch, so probing costs the owner
     nothing. The deep path creates and deletes a real project plus a table,
     a row, a query and a site file — a dozen Drive calls. Callers that want
     that proof must ask for it with `deep: true`. */
  /* The probe must not be able to fail: it is the endpoint you call when things
     are already broken, and answering "temporary Google limit" because the
     Drive probe threw tells you nothing about what is actually wrong. */
  var driveMode;
  try { driveMode = DRV.mode; } catch (e) { driveMode = 'unavailable'; }
  var base = { service: 'gasBase', time: new Date().toISOString(), edge: cfConfigured_(), drive: driveMode, urlfetchToday: urlfetchCalls_() };
  if (!pid || !(p && p.deep)) return base;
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
}

function diagInfo_(pid) {
  need_(ctx, ROLES_DEV);
  var root = root_();
  var list = projectsAll_();
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var ok = true;
    try { projectFolder_(list[i].id); } catch (e) { ok = false; }
    out.push({ id: list[i].id, name: list[i].name, folder: ok });
  }
  return { root: { id: root.getId(), name: root.getName() }, projects: out, pid: pid || null };
}
