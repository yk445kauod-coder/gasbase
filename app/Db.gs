/**
 * Tables: schema metadata, row storage, filtering, and a change log for polling.
 * Files: p_<id>/db/_schema.json and p_<id>/db/t_<table>.json
 */

var MAX_TABLE_BYTES = 18 * 1024 * 1024;
var OWNER_FIELD = '_owner';

/* RLS defaults: every new table is locked down unless the caller opts out. */
var RLS_DEFAULTS = { rls: true, read: 'auth', write: 'own' };
var EVENT_LOG_SIZE = 1000;

function dbFolder_(pid) { return sub_(projectFolder_(pid), 'db'); }

function schemaGet_(pid) { return readJson_(dbFolder_(pid), '_schema.json', { tables: {} }); }
function schemaSave_(pid, schema) { return writeJson_(dbFolder_(pid), '_schema.json', schema); }

function tablesAll_(pid) {
  var schema = schemaGet_(pid);
  return Object.keys(schema.tables).map(function (name) {
    var t = schema.tables[name];
    return {
      name: name, columns: t.columns || [],
      rls: t.rls !== false,
      read: t.read || (t.rls === false ? 'public' : 'auth'),
      write: t.write || (t.rls === false ? 'auth' : 'own'),
      ownerField: t.ownerField || OWNER_FIELD,
      createdAt: t.createdAt, rows: tableRows_(pid, name).length
    };
  }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
}

function tableMeta_(pid, name) {
  var schema = schemaGet_(pid);
  if (!schema.tables[name]) throw new Error('Table not found: ' + name);
  return schema.tables[name];
}

/* Tables are sharded so a write touches one small file instead of the whole
   table. A table without a .meta file is still read from the legacy single
   file, and is migrated the first time it is written. */
var SHARD_SIZE = 500;

function tableRows_(pid, name) {
  var db = dbFolder_(pid);
  var meta = readJson_(db, 't_' + name + '.meta', null);
  if (meta && meta.shards) {
    var out = [];
    for (var i = 0; i < meta.shards; i++) {
      var part = readJson_(db, 't_' + name + '.__' + i + '.json', []);
      if (part && part.length) out = out.concat(part);
    }
    return out;
  }
  return readJson_(db, 't_' + name + '.json', []);
}

function tableRowsSave_(pid, name, rows) {
  var json = JSON.stringify(rows);
  if (json.length > MAX_TABLE_BYTES) throw new Error('Table too large (' + json.length + ' bytes); use Sheets for big datasets');
  var db = dbFolder_(pid);
  var meta = readJson_(db, 't_' + name + '.meta', null);
  var shards = Math.max(1, Math.ceil(rows.length / SHARD_SIZE));
  for (var i = 0; i < shards; i++) {
    writeJson_(db, 't_' + name + '.__' + i + '.json', rows.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE));
  }
  if (meta && meta.shards > shards) {
    for (var j = shards; j < meta.shards; j++) writeJson_(db, 't_' + name + '.__' + j + '.json', []);
  }
  writeJson_(db, 't_' + name + '.meta', { shards: shards, total: rows.length });
  return rows.length;
}

/* Rewrites every shard so deleted/emptied ones collapse back to the minimum.
   Cheap when the table is small, and the only way shard counts shrink. */
function tableCompact_(pid, name) {
  tableMeta_(pid, name);
  var db = dbFolder_(pid);
  var meta = readJson_(db, 't_' + name + '.meta', null);
  var rows = tableRows_(pid, name);
  var before = (meta && meta.shards) || 0;
  tableRowsSave_(pid, name, rows);
  return { table: name, rows: rows.length, shardsBefore: before,
           shardsAfter: Math.max(1, Math.ceil(rows.length / SHARD_SIZE)) };
}

/* Appends to the last shard only. Returns the new total, or null when the
   table is not sharded yet so the caller can fall back to a full save. */
function tableRowsAppend_(pid, name, created) {
  var db = dbFolder_(pid);
  var meta = readJson_(db, 't_' + name + '.meta', null);
  if (!meta || !meta.shards) return null;
  var idx = meta.shards - 1;
  var last = readJson_(db, 't_' + name + '.__' + idx + '.json', []);
  if (last.length + created.length > SHARD_SIZE) { idx++; last = []; }
  writeJson_(db, 't_' + name + '.__' + idx + '.json', last.concat(created));
  writeJson_(db, 't_' + name + '.meta', { shards: idx + 1, total: (meta.total || 0) + created.length });
  return (meta.total || 0) + created.length;
}

function tableCreate_(pid, name, columns, opts) {
  var tname = slug_(name);
  var schema = schemaGet_(pid);
  if (schema.tables[tname]) throw new Error('Table already exists: ' + tname);
  var rls = !(opts && opts.rls === false);
  schema.tables[tname] = {
    columns: (columns || []).map(function (c) {
      return { name: slug_(c.name || c), type: c.type || 'text', nullable: c.nullable !== false };
    }),
    rls: rls,
    read: (opts && opts.read) || (rls ? RLS_DEFAULTS.read : 'public'),
    write: (opts && opts.write) || (rls ? RLS_DEFAULTS.write : 'auth'),
    ownerField: OWNER_FIELD,
    createdAt: now_()
  };
  schemaSave_(pid, schema);
  cacheDrop_('j:' + dbFolder_(pid).getId() + ':t_' + tname + '.json');
  return { name: tname, columns: schema.tables[tname].columns };
}

function tableAlter_(pid, name, patch) {
  var schema = schemaGet_(pid);
  if (!schema.tables[name]) throw new Error('Table not found: ' + name);
  if (patch.read) schema.tables[name].read = patch.read;
  if (patch.write) schema.tables[name].write = patch.write;
  if (patch.rls !== undefined) schema.tables[name].rls = !!patch.rls;
  if (patch.columns) {
    schema.tables[name].columns = patch.columns.map(function (c) {
      return { name: slug_(c.name || c), type: c.type || 'text', nullable: c.nullable !== false };
    });
  }
  schemaSave_(pid, schema);
  return schema.tables[name];
}

function tableDrop_(pid, name) {
  var schema = schemaGet_(pid);
  if (!schema.tables[name]) throw new Error('Table not found: ' + name);
  delete schema.tables[name];
  schemaSave_(pid, schema);
  jsonDrop_(dbFolder_(pid), 't_' + name + '.json');
  return { dropped: name };
}

/* ---------------- rows ---------------- */

/** expand: { field: targetTable } -> adds <field>_obj with the referenced row. */
function expandRows_(pid, rows, expand) {
  var out = rows.map(function (r) { return merge_({}, r); });
  Object.keys(expand).forEach(function (field) {
    var target = String(expand[field]);
    var ids = {};
    out.forEach(function (r) { var v = r[field]; if (typeof v === 'string' && v) ids[v] = 1; });
    if (!Object.keys(ids).length) return;
    var byId = {};
    tableRows_(pid, target).forEach(function (r) { byId[r.id] = r; });
    out.forEach(function (r) {
      var hit = byId[r[field]];
      if (!hit) return;
      var copy = {};
      Object.keys(hit).forEach(function (k) {
        if (k !== 'passwordHash' && k !== 'salt') copy[k] = hit[k];
      });
      r[field + '_obj'] = copy;
    });
  });
  return out;
}

function rowsQuery_(pid, name, opts) {
  opts = opts || {};
  var meta = tableMeta_(pid, name);
  var rows = tableRows_(pid, name);
  var where = opts.where;
  if (typeof where === 'string') where = JSON.parse(where);
  if (where) rows = rows.filter(function (r) { return matches_(r, where); });

  var sort = opts.sort || opts.order;
  if (typeof sort === 'string') sort = parseSort_(sort);
  if (sort && Object.keys(sort).length) {
    var keys = Object.keys(sort);
    rows = rows.slice().sort(function (a, b) {
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i], dir = sort[k] < 0 ? -1 : 1;
        var av = a[k], bv = b[k];
        if (av === bv) continue;
        if (av === undefined || av === null) return 1;
        if (bv === undefined || bv === null) return -1;
        return (av < bv ? -1 : 1) * dir;
      }
      return 0;
    });
  }
  var offset = Number(opts.offset || 0), limit = Number(opts.limit || 0);
  var total = rows.length;
  if (offset) rows = rows.slice(offset);
  if (limit > 0) rows = rows.slice(0, limit);
  var select = opts.select;
  if (typeof select === 'string') select = select.split(',').map(function (s) { return s.trim(); });
  if (select && select.length) {
    rows = rows.map(function (r) {
      var o = {};
      select.forEach(function (c) { if (c in r) o[c] = r[c]; });
      return o;
    });
  }
  var expand = opts.expand;
  if (typeof expand === 'string') { try { expand = JSON.parse(expand); } catch (e) { expand = null; } }
  if (expand && typeof expand === 'object') rows = expandRows_(pid, rows, expand);
  return { rows: rows, total: total, table: name, columns: meta.columns };
}

/* Numeric aggregates over rows the caller can already read. count is always
   present; the stats stay null when the field holds no numbers, so a caller
   never sees avg: 0 for a column that simply has no numbers in it. */
function rowsAggregate_(pid, p, ctx) {
  requireProject_(pid);
  if (!canRead_(pid, p.table, ctx)) {
    var _m = tableMeta_(pid, p.table);
    throw new Error('Forbidden: cannot read "' + p.table + '" (role=' + ctx.role + ' read=' + _m.read + ' rls=' + _m.rls + ')');
  }
  var q = merge_({}, p);
  var scope = rlsScope_(pid, p.table, ctx, false);
  if (scope) q.where = scopeWhere_(scope, p.where);
  q.limit = 0;
  q.offset = 0;
  delete q.select;
  delete q.expand;
  var rows = rowsQuery_(pid, p.table, q).rows;
  var field = p.field || p.column || null;
  var out = { table: p.table, count: rows.length, field: field,
              numbers: 0, sum: null, avg: null, min: null, max: null };
  if (!field) return out;
  var sum = 0, min = null, max = null;
  for (var i = 0; i < rows.length; i++) {
    var v = rows[i][field];
    if (v === null || v === undefined || v === '') continue;
    var n = Number(v);
    if (isNaN(n)) continue;
    out.numbers++;
    sum += n;
    if (min === null || n < min) min = n;
    if (max === null || n > max) max = n;
  }
  if (!out.numbers) return out;
  out.sum = sum;
  out.avg = sum / out.numbers;
  out.min = min;
  out.max = max;
  return out;
}

/* Count matching rows without shipping them to the caller. Shares rowsList_'s
   auth and RLS scope, so a count can never reveal rows the caller cannot read. */
function rowsCount_(pid, p, ctx) {
  requireProject_(pid);
  if (!canRead_(pid, p.table, ctx)) {
    var _m = tableMeta_(pid, p.table);
    throw new Error('Forbidden: cannot read "' + p.table + '" (role=' + ctx.role + ' read=' + _m.read + ' rls=' + _m.rls + ')');
  }
  var q = merge_({}, p);
  var scope = rlsScope_(pid, p.table, ctx, false);
  if (scope) q.where = scopeWhere_(scope, p.where);
  q.limit = 1;
  q.offset = 0;
  delete q.select;
  delete q.expand;
  return { table: p.table, count: rowsQuery_(pid, p.table, q).total };
}

function rowsInsert_(pid, name, input, actor) {
  tableMeta_(pid, name);
  var list = Array.isArray(input) ? input : [input];
  var lock = lockAcquire_(30000);
  try {
    var rows = tableRows_(pid, name);
    var created = list.map(function (raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Each row must be an object');
      var row = coerceRow_(pid, name, raw);
      row.id = row.id || uuid_();
      row._created = now_();
      row._updated = row._created;
      row._owner = actor || 'anon';
      return row;
    });
    var total = tableRowsAppend_(pid, name, created);
    if (total === null) {
      rows = rows.concat(created);
      total = tableRowsSave_(pid, name, rows);
    }
    eventsAppend_(pid, name, 'insert', created.map(function (r) { return r.id; }));
    return { inserted: created.length, ids: created.map(function (r) { return r.id; }), total: total };
  } finally { lockRelease_(lock); }
}

function rowsUpdate_(pid, name, opts, patch) {
  tableMeta_(pid, name);
  if (!patch || typeof patch !== 'object') throw new Error('patch must be an object');
  var lock = lockAcquire_(30000);
  try {
    var rows = tableRows_(pid, name);
    var where = opts.id ? { id: opts.id } : (opts.where || null);
    if (typeof where === 'string') where = JSON.parse(where);
    if (!where) throw new Error('Provide "id" or "where"');
    var changed = [];
    rows = rows.map(function (r) {
      if (!matches_(r, where)) return r;
      var next = coerceRow_(pid, name, merge_(r, patch));
      next.id = r.id; next._created = r._created; next._updated = now_(); next._owner = r._owner;
      changed.push(r.id);
      return next;
    });
    if (!changed.length) throw new Error('No rows matched');
    tableRowsSave_(pid, name, rows);
    eventsAppend_(pid, name, 'update', changed);
    return { updated: changed.length, ids: changed };
  } finally { lockRelease_(lock); }
}

function rowsDelete_(pid, name, opts) {
  tableMeta_(pid, name);
  var lock = lockAcquire_(30000);
  try {
    var rows = tableRows_(pid, name);
    var where = opts.id ? { id: opts.id } : (opts.where || null);
    if (typeof where === 'string') where = JSON.parse(where);
    if (!where) throw new Error('Provide "id" or "where"');
    var removed = [];
    var kept = rows.filter(function (r) {
      if (matches_(r, where)) { removed.push(r.id); return false; }
      return true;
    });
    if (!removed.length) throw new Error('No rows matched');
    tableRowsSave_(pid, name, kept);
    eventsAppend_(pid, name, 'delete', removed);
    return { deleted: removed.length, ids: removed, total: kept.length };
  } finally { lockRelease_(lock); }
}

/* ---------------- change log (realtime polling) ---------------- */

function eventsFile_(pid) { return readJson_(projectFolder_(pid), 'events.json', { seq: 0, log: [] }); }

/** Writes are only worth a Drive round trip while a client is polling changes. */
/**
 * Change events are recorded by default: the real-time endpoints are part of
 * the product, and a subscription that silently never fires is worse than the
 * extra write. `realtimeOff` sets the flag for projects that do not want it.
 */
function realtimeActive_(pid) {
  var c = cache_();
  if (!c) return true;
  try { return !c.get('rt:off:' + pid); } catch (e) { return true; }
}

function eventsAppend_(pid, table, op, ids) {
  if (!realtimeActive_(pid)) return;
  var box = eventsFile_(pid);
  box.seq = (box.seq || 0) + 1;
  box.log.push({ seq: box.seq, ts: now_(), table: table, op: op, ids: ids });
  if (box.log.length > EVENT_LOG_SIZE) box.log = box.log.slice(-EVENT_LOG_SIZE);
  writeJson_(projectFolder_(pid), 'events.json', box);
  rtPublish_(pid, box.seq);
  return box.seq;
}

function eventsSince_(pid, since) {
  var box = eventsFile_(pid);
  var from = Number(since || 0);
  var events = box.log.filter(function (e) { return e.seq > from; });
  return { seq: box.seq || 0, cursor: box.seq || 0, events: events, more: events.length > 0 };
}

/* ---------------- helpers ---------------- */

function merge_(a, b) {
  var out = {};
  Object.keys(a).forEach(function (k) { out[k] = a[k]; });
  Object.keys(b).forEach(function (k) { out[k] = b[k]; });
  return out;
}

function parseSort_(str) {
  var out = {};
  String(str).split(',').forEach(function (part) {
    var bits = part.trim().split(':');
    if (bits[0]) out[bits[0]] = (bits[1] === 'desc' || bits[1] === '-1') ? -1 : 1;
  });
  return out;
}

function coerceRow_(pid, name, row) {
  var meta = tableMeta_(pid, name);
  var cols = meta.columns || [];
  if (!cols.length) return row;
  var out = {};
  Object.keys(row).forEach(function (k) { out[k] = row[k]; });
  cols.forEach(function (c) {
    if (!(c.name in out)) return;
    var v = out[c.name];
    if (v === null || v === '') { if (!c.nullable) throw new Error('Column "' + c.name + '" is required'); return; }
    switch (c.type) {
      case 'number': out[c.name] = Number(v); break;
      case 'boolean': out[c.name] = (v === true || v === 'true' || v === 1); break;
      case 'timestamp': out[c.name] = new Date(v).toISOString(); break;
      case 'json': out[c.name] = typeof v === 'string' ? JSON.parse(v) : v; break;
      default: out[c.name] = String(v);
    }
  });
  return out;
}

function matches_(row, where) {
  if (where.$or) return where.$or.some(function (w) { return matches_(row, w); });
  if (where.$and) return where.$and.every(function (w) { return matches_(row, w); });
  var keys = Object.keys(where);
  for (var i = 0; i < keys.length; i++) {
    var field = keys[i], cond = where[field], value = dig_(row, field);
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      var ops = Object.keys(cond);
      for (var j = 0; j < ops.length; j++) {
        // The docs advertise contains / gt / in; the switch wants $contains / $gt /
        // $in. Accept both so a filter cannot fail silently by matching nothing.
        var op = String(ops[j]).charAt(0) === '$' ? ops[j] : '$' + ops[j], t = cond[ops[j]];
        switch (op) {
          case '$eq': if (value !== t) return false; break;
          case '$ne': if (value === t) return false; break;
          case '$gt': if (!(value > t)) return false; break;
          case '$gte': if (!(value >= t)) return false; break;
          case '$lt': if (!(value < t)) return false; break;
          case '$lte': if (!(value <= t)) return false; break;
          case '$in': if ((t || []).indexOf(value) < 0) return false; break;
          case '$nin': if ((t || []).indexOf(value) >= 0) return false; break;
          case '$contains': if (String(value).toLowerCase().indexOf(String(t).toLowerCase()) < 0) return false; break;
          case '$exists': if ((value !== undefined) !== !!t) return false; break;
          default: return false;
        }
      }
    } else if (value !== cond) return false;
  }
  return true;
}

function dig_(obj, path) {
  return String(path).split('.').reduce(function (o, k) {
    return o === null || o === undefined ? undefined : o[k];
  }, obj);
}

function rlsEnable_(pid) {
  need_(ctx, ROLES_DEV);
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
}

function rowsList_(pid, p, ctx) {
  requireProject_(pid);
  if (!canRead_(pid, p.table, ctx)) {
    var _m = tableMeta_(pid, p.table);
    throw new Error('Forbidden: cannot read "' + p.table + '" (role=' + ctx.role + ' read=' + _m.read + ' rls=' + _m.rls + ')');
  }
  var q = merge_({}, p);
  var scope = rlsScope_(pid, p.table, ctx, false);
  if (scope) q.where = scopeWhere_(scope, p.where);
  return rowsQuery_(pid, p.table, q);
}

/* What the caller may do with a table, before it tries. A UI can hide an action
   instead of firing a request that fails. Answers with the same canRead_ /
   canWrite_ the real handlers use, so the answer cannot drift from the truth. */
function rowsCheck_(pid, p, ctx) {
  requireProject_(pid);
  var table = p.table;
  var meta = tableMeta_(pid, table);
  var read = false, write = false;
  try { read = !!canRead_(pid, table, ctx); } catch (e) { read = false; }
  try { write = !!canWrite_(pid, table, ctx); } catch (e) { write = false; }
  return {
    table: table,
    role: ctx.role,
    read: read,
    write: write,
    mode: { read: meta.read || (meta.rls === false ? 'public' : 'auth'),
            write: meta.write || (meta.rls === false ? 'auth' : 'own') },
    ownerField: meta.ownerField || OWNER_FIELD
  };
}
