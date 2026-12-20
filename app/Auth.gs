/**
 * Per-project end-user authentication (email + password) with signed tokens.
 */

var USER_TOKEN_TTL = 7 * 24 * 3600 * 1000;

function usersBox_(pid) { return readJson_(sub_(projectFolder_(pid), 'auth'), 'users.json', { users: [] }); }
function usersSave_(pid, box) { return writeJson_(sub_(projectFolder_(pid), 'auth'), 'users.json', box); }

function authSignup_(pid, email, password, meta) {
  var mail = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new Error('Invalid email');
  if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters');
  var box = usersBox_(pid);
  if (box.users.some(function (u) { return u.email === mail; })) throw new Error('Email already registered');
  var salt = Utilities.getUuid();
  var user = {
    id: uuid_(), email: mail, salt: salt, hash: hashPw_(password, salt),
    createdAt: now_(), lastLogin: null, meta: meta || {}
  };
  box.users.push(user);
  usersSave_(pid, box);
  return authLogin_(pid, mail, password);
}

function authLogin_(pid, email, password) {
  var mail = String(email || '').trim().toLowerCase();
  var box = usersBox_(pid);
  var user = null;
  for (var i = 0; i < box.users.length; i++) if (box.users[i].email === mail) { user = box.users[i]; break; }
  if (!user) throw new Error('Invalid email or password');
  if (hashPw_(password, user.salt) !== user.hash) throw new Error('Invalid email or password');
  user.lastLogin = now_();
  usersSave_(pid, box);
  var project = projectGet_(pid);
  var token = sign_({ pid: pid, uid: user.id, email: user.email, exp: Date.now() + USER_TOKEN_TTL }, project.serviceKey);
  return { token: token, user: publicUser_(user), expiresIn: USER_TOKEN_TTL / 1000 };
}

function authUsers_(pid) {
  return usersBox_(pid).users.map(publicUser_).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
}

function authDeleteUser_(pid, id) {
  var box = usersBox_(pid);
  var next = box.users.filter(function (u) { return u.id !== id; });
  if (next.length === box.users.length) throw new Error('User not found');
  box.users = next;
  usersSave_(pid, box);
  return { deleted: id };
}

function authSetPassword_(pid, id, password) {
  if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters');
  var box = usersBox_(pid);
  for (var i = 0; i < box.users.length; i++) {
    if (box.users[i].id === id) {
      box.users[i].salt = Utilities.getUuid();
      box.users[i].hash = hashPw_(password, box.users[i].salt);
      usersSave_(pid, box);
      return { updated: id };
    }
  }
  throw new Error('User not found');
}

function publicUser_(u) {
  return { id: u.id, email: u.email, createdAt: u.createdAt, lastLogin: u.lastLogin, meta: u.meta || {} };
}

/**
 * Password reset without email: the project owner generates a 6-digit code and
 * hands it to the user out of band, so no extra Google scope is needed.
 */
function authResetCode_(pid, email) {
  var mail = String(email || '').trim().toLowerCase();
  if (!mail) throw new Error('Email is required');
  var dir = sub_(projectFolder_(pid), 'auth');
  var box = readJson_(dir, '_resets.json', { codes: {} });
  var code = String(Math.floor(100000 + Math.random() * 900000));
  box.codes[mail] = { code: code, exp: Date.now() + 15 * 60000 };
  var keys = Object.keys(box.codes);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(function (k) { delete box.codes[k]; });
  writeJson_(dir, '_resets.json', box);
  return { email: mail, code: code, expiresIn: 900 };
}

function authReset_(pid, email, code, password) {
  var mail = String(email || '').trim().toLowerCase();
  var dir = sub_(projectFolder_(pid), 'auth');
  var box = readJson_(dir, '_resets.json', { codes: {} });
  var rec = box.codes[mail];
  if (!rec || String(rec.code) !== String(code || '').trim()) throw new Error('Incorrect code');
  if (Date.now() > Number(rec.exp || 0)) { delete box.codes[mail]; writeJson_(dir, '_resets.json', box); throw new Error('The code has expired'); }
  var users = authUsers_(pid);
  var user = null;
  for (var i = 0; i < users.length; i++) if (String(users[i].email).toLowerCase() === mail) user = users[i];
  if (!user) throw new Error('User not found');
  authSetPassword_(pid, user.id, password);
  delete box.codes[mail];
  writeJson_(dir, '_resets.json', box);
  return { ok: true, email: mail };
}
