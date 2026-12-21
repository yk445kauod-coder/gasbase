/**
 * gasBase data plane at the edge.
 *
 * The console used to talk to Apps Script, and every Drive read there costs one
 * UrlFetchApp call against a 20,000/day ceiling. This worker serves the same
 * action envelope from Workers KV, so the console stops touching Google for
 * data at all. Documents keep the Drive store's keys (`j:<pid>:<name>`), so a
 * project can be mirrored and cut over without a schema migration.
 */
/** Auth, sessions and row-level rules for the edge data plane. */

const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL = 60 * 60 * 24 * 7;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

async function hashPassword(password, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return hex(bits);
}

/* Comparing digests with === leaks their prefix length through timing. */
function sameDigest(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function createSession(env, user, projectId) {
  const token = randomHex(24);
  const payload = { userId: user.id, email: user.email, role: user.role || 'user', projectId };
  await env.STORE.put(`s:${token}`, JSON.stringify(payload), { expirationTtl: SESSION_TTL });
  return { token, expiresIn: SESSION_TTL, user: { id: user.id, email: user.email, role: payload.role } };
}

async function dropSession(env, token) {
  if (token) await env.STORE.delete(`s:${token}`);
}

async function readSession(env, request, body) {
  const header = request.headers.get('authorization') || '';
  const token = (header.replace(/^Bearer\s+/i, '') || (body && body.token) || '').trim();
  if (!token) return null;
  const raw = await env.STORE.get(`s:${token}`);
  if (!raw) return null;
  try {
    return Object.assign(JSON.parse(raw), { token });
  } catch {
    return null;
  }
}

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));

function validateSignup(email, password) {
  if (!isEmail(email)) throw new Error('Enter a valid email address');
  if (String(password || '').length < 8) throw new Error('The password must be at least 8 characters');
}

/**
 * Rule evaluation. A rule is one of `public`, `auth`, `own`, `service`.
 * `own` compares the row's owner stamp, which is written on insert.
 */
function allowsRow(rule, ctx, row) {
  if (rule === 'public') return true;
  if (!ctx) return false;
  if (ctx.role === 'service' || ctx.role === 'dev') return true;
  if (rule === 'auth') return true;
  if (rule === 'own') return !!row && row._owner === ctx.userId;
  return false;
}

function allowsWrite(rule, ctx) {
  if (rule === 'public') return true;
  if (!ctx) return false;
  if (ctx.role === 'service' || ctx.role === 'dev') return true;
  if (rule === 'auth' || rule === 'own') return true;
  return false;
}

const OWNER_FIELD = '_owner';


const JSON_HEAD = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-allow-methods': 'GET, POST, OPTIONS'
};

const ok = (data) => new Response(JSON.stringify({ ok: true, data }), { headers: JSON_HEAD });

const fail = (msg, code = 400) => {
  const err = new Error(String(msg));
  err.status = code;
  return err;
};

const key = (pid, name) => `j:${pid}:${name}`;

async function readDoc(env, pid, name, fallback) {
  const raw = await env.STORE.get(key(pid, name), 'text');
  if (raw === null) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

async function writeDoc(env, pid, name, value) {
  await env.STORE.put(key(pid, name), JSON.stringify(value));
  return value;
}

const slug = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
const uid = (p) => (p || '') + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
const now = () => Date.now();

const schema = (env, pid) => readDoc(env, pid, 'schema.json', { tables: {} });
const events = (env, pid) => readDoc(env, pid, 'events.json', { seq: 0, log: [] });
const users = (env, pid) => readDoc(env, pid, 'users.json', { users: [] });

async function appendEvent(env, pid, table, op, ids) {
  const box = await events(env, pid);
  box.seq = (box.seq || 0) + 1;
  box.log.push({ seq: box.seq, ts: now(), table, op, ids });
  if (box.log.length > 500) box.log = box.log.slice(-500);
  await writeDoc(env, pid, 'events.json', box);
  return box.seq;
}

async function tableRule(env, pid, table, which) {
  const s = await schema(env, pid);
  const t = s.tables[slug(table)];
  if (!t) throw fail('Unknown table: ' + table, 404);
  return t[which] || 'auth';
}

async function requireProject(env, pid, ctx) {
  if (!ctx) throw fail('Not signed in', 401);
  if (ctx.role === 'dev') return null;
  const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
  const proj = root.projects.find((x) => x.id === pid);
  if (!proj) throw fail('Unknown project', 404);
  if (proj.owner && proj.owner !== ctx.userId) throw fail('That project is not yours', 403);
  return proj;
}

const actions = {
  async health() {
    return { service: 'gasBase-edge', time: new Date().toISOString(), store: 'kv', runtime: 'workers' };
  },

  /* ---------------- auth ---------------- */

  async devSignup(env, p, pid, ctx) {
    if (!pid) throw fail('A project is required', 400);
    validateSignup(p.email, p.password);
    const box = await users(env, pid);
    const email = String(p.email).trim().toLowerCase();
    if (box.users.some((u) => u.email === email)) throw fail('That email is already registered', 409);
    const salt = crypto.randomUUID().replace(/-/g, '');
    const user = {
      id: uid('u'),
      email,
      salt,
      passHash: await hashPassword(p.password, salt),
      role: box.users.length ? 'user' : 'dev',
      createdAt: now()
    };
    box.users.push(user);
    await writeDoc(env, pid, 'users.json', box);
    return createSession(env, user, pid);
  },

  async login(env, p, pid) {
    if (!pid) throw fail('A project is required', 400);
    const box = await users(env, pid);
    const email = String(p.email || '').trim().toLowerCase();
    const user = box.users.find((u) => u.email === email);
    /* Hash even when the email is unknown, so a wrong email and a wrong
       password take the same time to answer. */
    const salt = user ? user.salt : 'absent-user-placeholder';
    const digest = await hashPassword(String(p.password || ''), salt);
    if (!user || !sameDigest(digest, user.passHash)) throw fail('Wrong email or password', 401);
    return createSession(env, user, pid);
  },

  async me(env, p, pid, ctx) {
    if (!ctx) throw fail('Not signed in', 401);
    return { id: ctx.userId, email: ctx.email, role: ctx.role };
  },

  async devLogout(env, p, pid, ctx) {
    if (ctx && ctx.token) await dropSession(env, ctx.token);
    return { ok: true };
  },

  /* ---------------- projects and tables ---------------- */

  async projects(env, p, pid, ctx) {
    if (!ctx) throw fail('Not signed in', 401);
    const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
    if (ctx.role === 'dev') return root.projects;
    return root.projects.filter((x) => !x.owner || x.owner === ctx.userId);
  },

  async projectCreate(env, p, pid, ctx) {
    const name = String(p.name || '').trim();
    if (!name) throw fail('Project name is required', 400);
    const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
    /* A fresh store has no account yet, so the first project has to be
       creatable anonymously. After that the door closes. */
    if (!ctx && root.bootstrapped) throw fail('Not signed in', 401);
    const proj = { id: uid('p'), name, owner: ctx ? ctx.userId : 'bootstrap', createdAt: now() };
    root.projects.push(proj);
    root.bootstrapped = true;
    await writeDoc(env, '_root', 'projects.json', root);
    await writeDoc(env, proj.id, 'schema.json', { tables: {} });
    return proj;
  },

  async tables(env, p, pid, ctx) {
    await requireProject(env, pid, ctx);
    const s = await schema(env, pid);
    return Object.keys(s.tables).map((name) => ({
      name,
      columns: s.tables[name].columns || [],
      read: s.tables[name].read || 'auth',
      write: s.tables[name].write || 'own'
    }));
  },

  async tableCreate(env, p, pid, ctx) {
    await requireProject(env, pid, ctx);
    const name = slug(p.table || p.name);
    if (!name) throw fail('Table name is required', 400);
    const s = await schema(env, pid);
    if (s.tables[name]) throw fail('Table already exists: ' + name, 409);
    s.tables[name] = {
      columns: (p.columns || []).map((c) => ({
        name: slug(c.name || c),
        type: c.type || 'text',
        nullable: c.nullable !== false
      })),
      read: p.read || 'auth',
      write: p.write || 'own',
      createdAt: now()
    };
    await writeDoc(env, pid, 'schema.json', s);
    await writeDoc(env, pid, `t_${name}.json`, { rows: [] });
    await appendEvent(env, pid, name, 'create', []);
    return { name, columns: s.tables[name].columns, read: s.tables[name].read, write: s.tables[name].write };
  },

  /* ---------------- rows (rules enforced) ---------------- */

  async rows(env, p, pid, ctx) {
    const table = slug(p.table);
    const rule = await tableRule(env, pid, table, 'read');
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    let rows = box.rows || [];
    if (rule !== 'public' && rule !== 'auth') {
      if (!ctx) throw fail('Not signed in', 401);
      rows = rows.filter((r) => allowsRow(rule, ctx, r));
    } else if (rule === 'auth' && !ctx) {
      throw fail('Not signed in', 401);
    }
    if (p.q) {
      const needle = String(p.q).toLowerCase();
      rows = rows.filter((r) => JSON.stringify(r).toLowerCase().includes(needle));
    }
    const total = rows.length;
    const limit = Math.min(Number(p.limit || p.pageSize || 50), 500);
    const offset = Number(p.offset || Number(p.page || 0) * limit);
    return { rows: rows.slice(offset, offset + limit), total, limit, offset, rule };
  },

  async rowInsert(env, p, pid, ctx) {
    const table = slug(p.table);
    const rule = await tableRule(env, pid, table, 'write');
    if (!allowsWrite(rule, ctx)) throw fail('Not allowed to write this table', 403);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const incoming = Array.isArray(p.rows) ? p.rows : [p.row || {}];
    const added = incoming.map((doc) => {
      const row = Object.assign({}, doc, {
        id: doc.id || uid('r'),
        _created: now(),
        _updated: now()
      });
      if (rule === 'own' && ctx) row[OWNER_FIELD] = ctx.userId;
      box.rows.push(row);
      return row;
    });
    await writeDoc(env, pid, `t_${table}.json`, box);
    await appendEvent(env, pid, table, 'insert', added.map((r) => r.id));
    return { inserted: added.length, ids: added.map((r) => r.id), rows: added };
  },

  async rowUpdate(env, p, pid, ctx) {
    const table = slug(p.table);
    const rule = await tableRule(env, pid, table, 'write');
    if (!allowsWrite(rule, ctx)) throw fail('Not allowed to write this table', 403);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const target = box.rows.find((r) => r.id === p.id);
    if (!target) throw fail('No row with that id', 404);
    if (rule === 'own' && !allowsRow(rule, ctx, target)) throw fail('That row is not yours', 403);
    const patch = Object.assign({}, p.row || p.data || {});
    delete patch.id;
    delete patch._created;
    delete patch[OWNER_FIELD];
    Object.assign(target, patch, { _updated: now() });
    await writeDoc(env, pid, `t_${table}.json`, box);
    await appendEvent(env, pid, table, 'update', [p.id]);
    return { updated: 1, row: target };
  },

  async rowDelete(env, p, pid, ctx) {
    const table = slug(p.table);
    const rule = await tableRule(env, pid, table, 'write');
    if (!allowsWrite(rule, ctx)) throw fail('Not allowed to write this table', 403);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const target = box.rows.find((r) => r.id === p.id);
    if (!target) return { deleted: 0 };
    if (rule === 'own' && !allowsRow(rule, ctx, target)) throw fail('That row is not yours', 403);
    box.rows = box.rows.filter((r) => r.id !== p.id);
    await writeDoc(env, pid, `t_${table}.json`, box);
    await appendEvent(env, pid, table, 'delete', [p.id]);
    return { deleted: 1 };
  },

  /* ---------------- realtime ---------------- */

  /* A long poll. Apps Script could not hold a socket; neither can a plain
     Worker, so the shape stays the same and the cost does not: the change log
     is re-read on a backoff that grows to 5s instead of every 600ms. */
  async rtPoll(env, p, pid, ctx) {
    const since = Number(p.since || p.cursor || 0);
    const tables = p.tables ? String(p.tables).split(',').map(slug) : null;
    const waitMs = Math.min(Math.max(Number(p.wait || 20), 1), 25) * 1000;
    const t0 = Date.now();
    let tick = 600;
    let box = await events(env, pid);
    for (;;) {
      let out = (box.log || []).filter((e) => e.seq > since);
      if (tables) out = out.filter((e) => tables.indexOf(e.table) !== -1);
      if (out.length) return { events: out, cursor: box.seq || 0, waited: Date.now() - t0, timedOut: false };
      if (Date.now() - t0 >= waitMs) return { events: [], cursor: box.seq || 0, waited: Date.now() - t0, timedOut: true };
      await new Promise((r) => setTimeout(r, tick));
      tick = Math.min(Math.round(tick * 1.6), 5000);
      box = await events(env, pid);
    }
  },

  async rtHistory(env, p, pid) {
    const box = await events(env, pid);
    const since = Number(p.since || 0);
    const tables = p.tables ? String(p.tables).split(',').map(slug) : null;
    let out = (box.log || []).filter((e) => e.seq > since);
    if (tables) out = out.filter((e) => tables.indexOf(e.table) !== -1);
    return { events: out, cursor: box.seq || 0 };
  },

  /* ---------------- migration ---------------- */

  /* Projects written before ownership existed carry no owner, which let any
     signed-in caller through. This assigns the strays to the calling dev. */
  async claimProjects(env, p, pid, ctx) {
    if (!ctx) throw fail('Not signed in', 401);
    if (ctx.role !== 'dev') throw fail('Only a dev can claim projects', 403);
    const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
    let claimed = 0;
    root.projects.forEach((pr) => {
      if (!pr.owner) {
        pr.owner = ctx.userId;
        claimed++;
      }
    });
    await writeDoc(env, '_root', 'projects.json', root);
    return { claimed, total: root.projects.length, owner: ctx.userId };
  },

  async changes(env, p, pid) {
    const box = await events(env, pid);
    const since = Number(p.since || 0);
    return { seq: box.seq || 0, cursor: box.seq || 0, events: box.log.filter((e) => e.seq > since) };
  }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: JSON_HEAD });
    if (url.pathname !== '/' && url.pathname !== '/api') {
      return new Response(JSON.stringify({ ok: false, error: 'Not found' }), { status: 404, headers: JSON_HEAD });
    }
    if (request.method === 'GET' && url.pathname === '/') return ok({ service: 'gasBase-edge' });

    let body = {};
    try { body = await request.json(); } catch { /* empty body */ }

    const action = body.action || url.searchParams.get('action') || 'health';
    const pid = body.project || body.pid || url.searchParams.get('project') || '';
    const payload = body.payload || body.data || {};
    const fn = actions[action];
    if (!fn) {
      return new Response(JSON.stringify({ ok: false, error: 'Unknown action: ' + action }), {
        status: 404,
        headers: JSON_HEAD
      });
    }

    try {
      const ctx = await readSession(env, request, body);
      return ok(await fn(env, payload, pid, ctx));
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      return new Response(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }), {
        status,
        headers: JSON_HEAD
      });
    }
  }
};
