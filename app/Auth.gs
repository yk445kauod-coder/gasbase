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
