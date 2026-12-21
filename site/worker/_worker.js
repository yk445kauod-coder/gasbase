/**
 * gasBase data plane at the edge.
 *
 * The console used to talk to Apps Script, and every Drive read there costs one
 * UrlFetchApp call against a 20,000/day ceiling. This worker serves the same
 * action envelope from Workers KV, so the console stops touching Google for
 * data at all. The document layout is deliberately identical to the Drive one
 * (`j:<pid>:<name>`), so a project can be mirrored and cut over without a
 * schema migration.
 */

const JSON_HEAD = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-allow-methods': 'GET, POST, OPTIONS'
};

const ok = (data) => new Response(JSON.stringify({ ok: true, data }), { headers: JSON_HEAD });
const bad = (msg, code = 400) =>
  new Response(JSON.stringify({ ok: false, error: String(msg) }), { status: code, headers: JSON_HEAD });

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
const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20);
const now = () => Date.now();

async function schema(env, pid) {
  return readDoc(env, pid, 'schema.json', { tables: {} });
}

async function events(env, pid) {
  return readDoc(env, pid, 'events.json', { seq: 0, log: [] });
}

async function appendEvent(env, pid, table, op, ids) {
  const box = await events(env, pid);
  box.seq = (box.seq || 0) + 1;
  box.log.push({ seq: box.seq, ts: now(), table, op, ids });
  if (box.log.length > 500) box.log = box.log.slice(-500);
  await writeDoc(env, pid, 'events.json', box);
  return box.seq;
}

const actions = {
  async health(env) {
    return { service: 'gasBase-edge', time: new Date().toISOString(), store: 'kv', runtime: 'workers' };
  },

  async projects(env) {
    const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
    return root.projects;
  },

  async projectCreate(env, p) {
    const name = String(p.name || '').trim();
    if (!name) throw new Error('Project name is required');
    const root = await readDoc(env, '_root', 'projects.json', { projects: [] });
    const proj = { id: 'p' + uid(), name, createdAt: now() };
    root.projects.push(proj);
    await writeDoc(env, '_root', 'projects.json', root);
    await writeDoc(env, proj.id, 'schema.json', { tables: {} });
    return proj;
  },

  async tables(env, p, pid) {
    const s = await schema(env, pid);
    return Object.keys(s.tables).map((name) => ({
      name,
      columns: s.tables[name].columns || [],
      read: s.tables[name].read || 'auth',
      write: s.tables[name].write || 'auth'
    }));
  },

  async tableCreate(env, p, pid) {
    const name = slug(p.table || p.name);
    if (!name) throw new Error('Table name is required');
    const s = await schema(env, pid);
    if (s.tables[name]) throw new Error('Table already exists: ' + name);
    s.tables[name] = {
      columns: (p.columns || []).map((c) => ({
        name: slug(c.name || c),
        type: c.type || 'text',
        nullable: c.nullable !== false
      })),
      read: p.read || 'auth',
      write: p.write || 'auth',
      createdAt: now()
    };
    await writeDoc(env, pid, 'schema.json', s);
    await writeDoc(env, pid, `t_${name}.json`, { rows: [] });
    await appendEvent(env, pid, name, 'create', []);
    return { name, columns: s.tables[name].columns };
  },

  async rows(env, p, pid) {
    const table = slug(p.table);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    let rows = box.rows || [];
    if (p.q) {
      const needle = String(p.q).toLowerCase();
      rows = rows.filter((r) => JSON.stringify(r).toLowerCase().includes(needle));
    }
    const total = rows.length;
    const limit = Math.min(Number(p.limit || p.pageSize || 50), 500);
    const offset = Number(p.offset || (Number(p.page || 0) * limit));
    return { rows: rows.slice(offset, offset + limit), total, limit, offset };
  },

  async rowInsert(env, p, pid) {
    const table = slug(p.table);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const incoming = Array.isArray(p.rows) ? p.rows : [p.row || {}];
    const added = incoming.map((doc) => {
      const row = Object.assign({}, doc, { id: doc.id || 'r' + uid(), _created: now(), _updated: now() });
      box.rows.push(row);
      return row;
    });
    await writeDoc(env, pid, `t_${table}.json`, box);
    await appendEvent(env, pid, table, 'insert', added.map((r) => r.id));
    return { inserted: added.length, ids: added.map((r) => r.id), rows: added };
  },

  async rowUpdate(env, p, pid) {
    const table = slug(p.table);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const patch = Object.assign({}, p.row || p.data || {});
    delete patch.id; delete patch._created;
    let hit = 0;
    box.rows = box.rows.map((r) => {
      if (r.id !== p.id) return r;
      hit++;
      return Object.assign({}, r, patch, { _updated: now() });
    });
    await writeDoc(env, pid, `t_${table}.json`, box);
    if (hit) await appendEvent(env, pid, table, 'update', [p.id]);
    return { updated: hit };
  },

  async rowDelete(env, p, pid) {
    const table = slug(p.table);
    const box = await readDoc(env, pid, `t_${table}.json`, { rows: [] });
    const before = box.rows.length;
    box.rows = box.rows.filter((r) => r.id !== p.id);
    await writeDoc(env, pid, `t_${table}.json`, box);
    const deleted = before - box.rows.length;
    if (deleted) await appendEvent(env, pid, table, 'delete', [p.id]);
    return { deleted };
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

    if (url.pathname === '/' || url.pathname === '/api') {
      if (request.method === 'GET' && url.pathname === '/') return ok({ service: 'gasBase-edge' });
      let body = {};
      try { body = await request.json(); } catch { /* empty body */ }
      const action = body.action || url.searchParams.get('action') || 'health';
      const pid = body.project || body.pid || url.searchParams.get('project') || '';
      const payload = body.payload || body.data || {};
      const fn = actions[action];
      if (!fn) return bad(`Unknown action: ${action}`, 404);
      try {
        return ok(await fn(env, payload, pid));
      } catch (err) {
        return bad(err && err.message ? err.message : err, 500);
      }
    }

    return bad('Not found', 404);
  }
};
