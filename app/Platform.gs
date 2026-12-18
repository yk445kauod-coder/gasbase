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
  projects: 20, rows: 200000, storageMb: 2048, domains: 5,
  features: ['20 مشروعًا', '200,000 صف لكل مشروع', '2GB على درايفك', 'أدوات MCP للوكيل',
             'RLS مفعّل افتراضيًا', 'نطاقات مخصصة', 'مجاني للأبد — بدون خطط أو فواتير']
};

/* legacy plan names keep resolving so existing developers are never locked out */
var PLANS = { free: FREE_PLAN, community: FREE_PLAN, starter: FREE_PLAN, pro: FREE_PLAN, scale: FREE_PLAN };

var PLANS_NOTE = 'gasBase مجاني بالكامل ومفتوح المصدر. الحدود حماية لحصة Google المشتركة، مش بوابة دفع.';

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
  return PLANS[dev && dev.plan] || PLANS.free;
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
  if (!name) throw new Error('اسم المطوّر مطلوب');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('بريد غير صالح');
  if (String(input.password || '').length < 8) throw new Error('كلمة المرور 8 أحرف على الأقل');

  var p = platform_();
  if (devFind_(p, email)) throw new Error('هذا البريد مسجّل بالفعل');

  var salt = uuid_();
  var dev = {
    id: 'd' + uuid_().replace(/-/g, '').slice(0, 10),
    name: name, email: email, plan: plan, status: 'active', createdAt: now_(),
    pw: { salt: salt, hash: hashPw_(input.password, salt) },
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
  if (!dev) throw new Error('بيانات الدخول غير صحيحة');
  if (dev.status !== 'active') throw new Error('الحساب موقوف — تواصل مع الدعم');
  if (hashPw_(password, dev.pw.salt) !== dev.pw.hash) throw new Error('بيانات الدخول غير صحيحة');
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

function devUsage_(dev) {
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
  var used = devUsage_(dev);
  var lim = used.limits;
  if (used.projects >= lim.projects) {
    throw new Error('وصلت للحد الأقصى للمشاريع في خطة ' + lim.label + ' (' + lim.projects + ')');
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

function cfKvPut_(key, value) {
  var c = cfCfg_();
  if (!cfConfigured_()) throw new Error('الحافة غير مهيّأة: أضف مفاتيح Cloudflare في إعدادات المنصّة');
  var res = UrlFetchApp.fetch(
    'https://api.cloudflare.com/client/v4/accounts/' + c.account + '/storage/kv/namespaces/' + c.namespace + '/values/' + encodeURIComponent(key),
    {
      method: 'put', contentType: 'text/plain', payload: value, muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + c.token }
    });
  if (res.getResponseCode() >= 300) throw new Error('Cloudflare: ' + res.getContentText().slice(0, 200));
  return true;
}

function cfKvDelete_(key) {
  var c = cfCfg_();
  if (!cfConfigured_()) return false;
  var res = UrlFetchApp.fetch(
    'https://api.cloudflare.com/client/v4/accounts/' + c.account + '/storage/kv/namespaces/' + c.namespace + '/values/' + encodeURIComponent(key),
    { method: 'delete', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + c.token } });
  return res.getResponseCode() < 300;
}

function signupEnabled_() {
  return props_().getProperty('SIGNUP') !== 'off';
}

function devSignup_(input) {
  if (!signupEnabled_()) throw new Error('التسجيل مغلق حاليًا — تواصل معنا لفتح حساب');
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
  if (!email) throw new Error('لم نتمكن من قراءة حساب Google — استخدم البريد وكلمة المرور');
  var p = platform_();
  var dev = devFind_(p, email);
  if (!dev) {
    if (!signupEnabled_()) throw new Error('لا يوجد حساب بهذا البريد — سجّل أولًا');
    devCreate_({ name: name || email.split('@')[0], email: email, password: uuid_(), plan: 'free' });
    dev = devFind_(platform_(), email);
  }
  if (!dev) throw new Error('تعذّر إنشاء الحساب');
  if (dev.status !== 'active') throw new Error('الحساب موقوف — تواصل مع الدعم');
  return { token: devToken_(dev), developer: devPublic_(dev), role: 'dev' };
}


/* ---------------- profile & account ---------------- */

function devById_(id) {
  var p = platform_();
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === id) return p.developers[i];
  throw new Error('الحساب غير موجود');
}

function devProfile_(dev) {
  var usage = devUsage_(dev);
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
  if (name.length < 2) throw new Error('الاسم قصير جدًا');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('بريد غير صالح');

  var p = platform_();
  var clash = devFind_(p, email);
  if (clash && clash.id !== dev.id) throw new Error('هذا البريد مسجّل بالفعل');
  for (var i = 0; i < p.developers.length; i++) {
    if (p.developers[i].id === dev.id) {
      p.developers[i].name = name;
      p.developers[i].email = email;
      p.developers[i].updatedAt = now_();
      platformSave_(p);
      return devProfile_(p.developers[i]);
    }
  }
  throw new Error('الحساب غير موجود');
}

function devSetPassword_(dev, input) {
  var next = String(input.next || '');
  if (next.length < 8) throw new Error('كلمة المرور الجديدة 8 أحرف على الأقل');
  if (next !== String(input.confirm || next)) throw new Error('تأكيد كلمة المرور غير مطابق');

  var p = platform_();
  var rec = null;
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === dev.id) rec = p.developers[i];
  if (!rec) throw new Error('الحساب غير موجود');

  if (rec.pw) {
    if (hashPw_(String(input.current || ''), rec.pw.salt) !== rec.pw.hash) {
      throw new Error('كلمة المرور الحالية غير صحيحة');
    }
  }
  var salt = uuid_();
  rec.pw = { salt: salt, hash: hashPw_(next, salt) };
  rec.sessAt = Date.now();
  rec.updatedAt = now_();
  platformSave_(p);
  return { token: devToken_(rec), profile: devProfile_(rec), note: 'تم تحديث كلمة المرور' };
}

function devLogoutEverywhere_(dev) {
  var p = platform_();
  for (var i = 0; i < p.developers.length; i++) {
    if (p.developers[i].id === dev.id) {
      p.developers[i].sessAt = Date.now();
      platformSave_(p);
      return { ok: true, note: 'تم إنهاء كل الجلسات' };
    }
  }
  throw new Error('الحساب غير موجود');
}

function devDeleteAccount_(dev, input) {
  var p = platform_();
  var idx = -1;
  for (var i = 0; i < p.developers.length; i++) if (p.developers[i].id === dev.id) idx = i;
  if (idx < 0) throw new Error('الحساب غير موجود');
  var rec = p.developers[idx];

  if (rec.pw) {
    if (hashPw_(String(input.password || ''), rec.pw.salt) !== rec.pw.hash) {
      throw new Error('كلمة المرور غير صحيحة');
    }
  }
  if (String(input.confirm || '').trim().toLowerCase() !== String(rec.email).toLowerCase()) {
    throw new Error('اكتب بريد الحساب للتأكيد');
  }

  var owned = projectsAll_().filter(function (x) { return x.owner === dev.id; });
  owned.forEach(function (pr) { try { projectDelete_(pr.id); } catch (e) {} });
  p.developers.splice(idx, 1);
  platformSave_(p);
  return { ok: true, deletedProjects: owned.length };
}
