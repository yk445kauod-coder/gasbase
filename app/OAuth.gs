/**
 * OAuth sign-in: Google Identity Services (ID token) + GitHub (authorization code).
 * Credentials live in platform.json under .oauth so the founder can rotate them
 * from the console without a redeploy.
 */

function oauthCfg_() {
  var p = platform_();
  var o = p.oauth || {};
  return {
    googleClientId: String(o.googleClientId || ''),
    // default to 'desktop' so an unconfigured client never renders Google's
    // 403 frame; set to 'web' once a Web-application client exists.
    googleClientType: String(o.googleClientType || 'desktop'),
    githubClientId: String(o.githubClientId || ''),
    githubSecret: String(o.githubSecret || ''),
    baseUrl: String(o.baseUrl || 'https://melonbase.pages.dev').replace(/\/+$/, ''),
    callback: String(o.callback || '/app')
  };
}

function oauthProviders_() {
  var c = oauthCfg_();
  return {
    google: !!c.googleClientId,
    // a Desktop-app client has no authorized JS origins, so the GIS button would
    // only render Google's 403 frame; only web clients can sign in from a page.
    googleReady: !!c.googleClientId && c.googleClientType !== 'desktop',
    github: !!(c.githubClientId && c.githubSecret),
    googleClientId: c.googleClientId,
    signup: signupEnabled_()
  };
}

function oauthSet_(input) {
  var p = platform_();
  var o = p.oauth || {};
  ['googleClientId', 'googleClientType', 'githubClientId', 'githubSecret', 'baseUrl', 'callback'].forEach(function (k) {
    if (input[k] !== undefined) o[k] = String(input[k] || '').trim();
  });
  p.oauth = o;
  platformSave_(p);
  return oauthProviders_();
}

/* find a developer by email, or create one without a password */
function devUpsert_(email, name, provider) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('البريد غير متاح من المزوّد');

  var p = platform_();
  var dev = devFind_(p, email);

  if (!dev) {
    if (!signupEnabled_()) throw new Error('التسجيل مغلق حاليًا — تواصل معنا لفتح حساب');
    dev = {
      id: 'd' + uuid_().replace(/-/g, '').slice(0, 10),
      name: String(name || email.split('@')[0]).trim() || email.split('@')[0],
      email: email,
      plan: 'free',
      status: 'active',
      createdAt: now_(),
      provider: provider,
      pw: null,
      slug: slug_(name || email.split('@')[0]) || ('dev' + Date.now().toString(36)),
      domain: '',
      projects: []
    };
    p.developers.push(dev);
    platformSave_(p);
    try { projectCreate_(dev.name + ' app', dev.id); } catch (e) {}
    audit_('oauth', 'developer.create', dev.id, { email: email, provider: provider });
  }

  if (dev.status !== 'active') throw new Error('الحساب موقوف — تواصل مع الدعم');
  var token = sign_({ role: 'dev', devId: dev.id, exp: Date.now() + 7 * 86400000 }, secret_());
  return { token: token, developer: devPublic_(dev), role: 'dev', provider: provider };
}

/* Kept for callers that still post an ID token straight to Apps Script.
   Token verification happens at the edge (/__mb/oauth/google -> authGoogleEdge),
   so this path only explains where to go instead of calling Google itself. */
function googleSignIn_() {
  throw new Error('سجّل بجوجل من زر Google في شاشة الدخول — التحقق بيتم على الحافة');
}

function githubState_() {
  return sign_({ n: uuid_(), exp: Date.now() + 10 * 60000, k: 'gh' }, secret_());
}

function githubStart_() {
  var cfg = oauthCfg_();
  if (!cfg.githubClientId) throw new Error('GitHub OAuth غير مهيّأ');
  var redirect = cfg.baseUrl + cfg.callback;
  var url = 'https://github.com/login/oauth/authorize'
    + '?client_id=' + encodeURIComponent(cfg.githubClientId)
    + '&redirect_uri=' + encodeURIComponent(redirect)
    + '&scope=' + encodeURIComponent('read:user user:email')
    + '&state=' + encodeURIComponent(githubState_());
  return { url: url };
}

function githubCallback_(code, state) {
  var cfg = oauthCfg_();
  if (!cfg.githubClientId || !cfg.githubSecret) throw new Error('GitHub OAuth غير مهيّأ');
  if (!code) throw new Error('لم يصل رمز GitHub');

  var st = verify_(state, secret_());
  if (!st || st.k !== 'gh' || !st.exp || st.exp < Date.now()) {
    throw new Error('جلسة GitHub منتهية — أعد المحاولة');
  }

  var ex = UrlFetchApp.fetch('https://github.com/login/oauth/access_token', {
    method: 'post',
    contentType: 'application/json',
    headers: { Accept: 'application/json' },
    payload: JSON.stringify({
      client_id: cfg.githubClientId,
      client_secret: cfg.githubSecret,
      code: code,
      redirect_uri: cfg.baseUrl + cfg.callback
    }),
    muteHttpExceptions: true
  });
  var tok = JSON.parse(ex.getContentText() || '{}');
  if (!tok.access_token) throw new Error(tok.error_description || 'فشل تبادل رمز GitHub');

  var hdr = { Authorization: 'Bearer ' + tok.access_token, Accept: 'application/vnd.github+json' };
  var me = JSON.parse(UrlFetchApp.fetch('https://api.github.com/user', { headers: hdr, muteHttpExceptions: true }).getContentText() || '{}');
  if (!me.login) throw new Error('تعذّر قراءة حساب GitHub');

  var email = me.email || '';
  if (!email) {
    var list = JSON.parse(UrlFetchApp.fetch('https://api.github.com/user/emails', { headers: hdr, muteHttpExceptions: true }).getContentText() || '[]');
    if (Array.isArray(list)) {
      var pick = list.filter(function (e) { return e.primary && e.verified; })[0]
        || list.filter(function (e) { return e.verified; })[0];
      if (pick) email = pick.email;
    }
  }
  if (!email) throw new Error('حساب GitHub بلا بريد موثّق');

  var out = devUpsert_(email, me.name || me.login, 'github');
  out.login = me.login;
  return out;
}

/* ---- edge-verified Google sign-in -------------------------------------
   The Cloudflare worker verifies the GIS ID token with Google (it has fetch),
   then signs {email|name|sub|aud|iat} with the shared edge key. Apps Script
   only has to check the HMAC, so sign-in works even when the deployment has
   not been granted script.external_request. */
function edgeKey_() {
  var p = platform_();
  if (!p.edgeKey) throw new Error('مفتاح الحافة غير مهيّأ');
  return p.edgeKey;
}

function edgeKeyInit_(input) {
  var p = platform_();
  if (p.edgeKey) return { set: false, reason: 'already-initialised' };
  var k = String(input.key || '').trim();
  if (k.length < 32) throw new Error('المفتاح قصير');
  p.edgeKey = k;
  platformSave_(p);
  return { set: true };
}

function authGoogleEdge_(input) {
  var cfg = oauthCfg_();
  if (!cfg.googleClientId) throw new Error('Google OAuth غير مهيّأ');
  var email = String(input.email || '').trim().toLowerCase();
  var name = String(input.name || '').trim();
  var sub = String(input.sub || '').trim();
  var aud = String(input.aud || '').trim();
  var iat = Number(input.iat || 0);
  var sig = String(input.sig || '');
  if (!email || !sub || !sig) throw new Error('بيانات Google ناقصة');
  if (aud !== cfg.googleClientId) throw new Error('رمز Google لمشروع آخر');
  if (!iat || Math.abs(Date.now() - iat) > 5 * 60000) throw new Error('انتهت صلاحية رمز Google');
  var want = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(email + '|' + name + '|' + sub + '|' + aud + '|' + iat, edgeKey_())
  ).replace(/=+$/, '');
  if (want !== sig) throw new Error('توقيع الحافة غير صحيح');
  return devUpsert_(email, name, 'google');
}
