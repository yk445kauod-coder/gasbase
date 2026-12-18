/**
 * A small PostgreSQL-flavoured SQL engine over the row store.
 *
 * Supported: SELECT (joins, aggregates, group by, having, distinct, order,
 * limit/offset, functions), INSERT ... VALUES (multi-row, RETURNING),
 * UPDATE ... SET ... WHERE, DELETE ... WHERE, CREATE/DROP/ALTER TABLE,
 * SHOW TABLES, DESCRIBE <table>.
 *
 * The parser is a hand-written tokenizer plus a recursive-descent statement
 * parser and a Pratt expression parser; the executor runs on plain arrays of
 * objects, so it can also be exercised outside Apps Script.
 */

var SQL_KEYWORDS = ('select from where group by having order limit offset join left right inner outer ' +
  'on as and or not null is in like between distinct insert into values update set delete create ' +
  'table drop alter add column show describe desc asc returning true false union all').split(' ');

/* ---------------- tokenizer ---------------- */

function sqlTokenize_(sql) {
  var s = String(sql), i = 0, out = [], n = s.length;
  function push(type, value) { out.push({ t: type, v: value }); }
  while (i < n) {
    var c = s[i];
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '-' && s[i + 1] === '-') { while (i < n && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; continue; }
    if (c === "'") {
      var buf = ''; i++;
      while (i < n) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") { buf += "'"; i += 2; continue; }
          i++; break;
        }
        buf += s[i++];
      }
      push('str', buf); continue;
    }
    if (c === '"' || c === '`') {
      var q = c, id = ''; i++;
      while (i < n && s[i] !== q) id += s[i++];
      i++;
      push('id', id); continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      var num = '';
      while (i < n && /[0-9._eE]/.test(s[i])) {
        if ((s[i] === 'e' || s[i] === 'E') && !/[0-9+-]/.test(s[i + 1] || '')) break;
        if ((s[i] === '+' || s[i] === '-') && !/[eE]/.test(s[i - 1])) break;
        num += s[i++];
      }
      push('num', Number(num)); continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      var word = '';
      while (i < n && /[A-Za-z0-9_$]/.test(s[i])) word += s[i++];
      push('id', word); continue;
    }
    var two = s.substr(i, 2);
    if (two === '<=' || two === '>=' || two === '!=' || two === '<>' || two === '||') { push('op', two); i += 2; continue; }
    if ('=<>+-*/(),.;%'.indexOf(c) >= 0) { push('op', c); i++; continue; }
    throw new Error('Unexpected character "' + c + '" at position ' + i);
  }
  out.push({ t: 'eof', v: null });
  return out;
}

/* ---------------- parser ---------------- */

function sqlParse_(sql) {
  var toks = sqlTokenize_(sql), pos = 0;

  function peek(k) { return toks[pos + (k || 0)]; }
  function next() { return toks[pos++]; }
  function isKw(w, k) {
    var tk = peek(k);
    return !!tk && tk.t === 'id' && String(tk.v).toLowerCase() === w;
  }
  function eatKw(w) { if (isKw(w)) { pos++; return true; } return false; }
  function expectKw(w) {
    if (!eatKw(w)) throw new Error('Expected ' + w.toUpperCase() + ' near "' + (peek().v === null ? 'end' : peek().v) + '"');
  }
  function isOp(o, k) { var tk = peek(k); return !!tk && tk.t === 'op' && tk.v === o; }
  function eatOp(o) { if (isOp(o)) { pos++; return true; } return false; }
  function expectOp(o) {
    if (!eatOp(o)) throw new Error('Expected "' + o + '" near "' + (peek().v === null ? 'end' : peek().v) + '"');
  }
  function ident() {
    var tk = peek();
    if (!tk || (tk.t !== 'id' && tk.t !== 'str')) throw new Error('Expected a name near "' + (tk && tk.v) + '"');
    pos++;
    return String(tk.v);
  }
  function qualified() {
    var a = ident();
    if (isOp('.')) { pos++; return { table: a, column: ident() }; }
    return { column: a };
  }

  var PREC = { or: 1, and: 2, not: 3, cmp: 4, concat: 5, add: 6, mul: 7 };

  function parseExpr() { return parseBinary(0); }

  function binaryOpAt() {
    var tk = peek();
    if (!tk) return null;
    if (tk.t === 'id') {
      var w = String(tk.v).toLowerCase();
      if (w === 'or') return { op: 'or', prec: PREC.or };
      if (w === 'and') return { op: 'and', prec: PREC.and };
      if (w === 'like') return { op: 'like', prec: PREC.cmp };
      if (w === 'not' && peek(1) && String(peek(1).v).toLowerCase() === 'like') return { op: 'notlike', prec: PREC.cmp, two: true };
      if (w === 'in') return { op: 'in', prec: PREC.cmp };
      if (w === 'is') return { op: 'is', prec: PREC.cmp };
      if (w === 'between') return { op: 'between', prec: PREC.cmp };
      return null;
    }
    if (tk.t !== 'op') return null;
    if (tk.v === '=' || tk.v === '!=' || tk.v === '<>' || tk.v === '<' || tk.v === '<=' || tk.v === '>' || tk.v === '>=') {
      return { op: tk.v, prec: PREC.cmp };
    }
    if (tk.v === '||') return { op: '||', prec: PREC.concat };
    if (tk.v === '+' || tk.v === '-') return { op: tk.v, prec: PREC.add };
    if (tk.v === '*' || tk.v === '/' || tk.v === '%') return { op: tk.v, prec: PREC.mul };
    return null;
  }

  function parseBinary(minPrec) {
    var left = parseUnary();
    for (;;) {
      var info = binaryOpAt();
      if (!info || info.prec < minPrec) break;
      pos += info.two ? 2 : 1;
      if (info.op === 'is') {
        var neg = eatKw('not');
        if (eatKw('null')) { left = { k: 'isnull', e: left, neg: neg }; continue; }
        throw new Error('Only IS [NOT] NULL is supported');
      }
      if (info.op === 'in') {
        expectOp('(');
        var list = [];
        if (!isOp(')')) { do { list.push(parseExpr()); } while (eatOp(',')); }
        expectOp(')');
        left = { k: 'in', e: left, list: list };
        continue;
      }
      if (info.op === 'between') {
        var lo = parseBinary(info.prec + 1);
        expectKw('and');
        var hi = parseBinary(info.prec + 1);
        left = { k: 'between', e: left, lo: lo, hi: hi };
        continue;
      }
      left = { k: 'bin', op: info.op, l: left, r: parseBinary(info.prec + 1) };
    }
    return left;
  }

  function parseUnary() {
    if (eatKw('not')) return { k: 'not', e: parseUnary() };
    if (isOp('-')) { pos++; return { k: 'neg', e: parseUnary() }; }
    if (isOp('+')) { pos++; return parseUnary(); }
    return parsePrimary();
  }

  function parsePrimary() {
    var tk = peek();
    if (!tk) throw new Error('Unexpected end of statement');
    if (tk.t === 'num' || tk.t === 'str') { pos++; return { k: 'lit', v: tk.v }; }
    if (isOp('(')) { pos++; var e = parseExpr(); expectOp(')'); return e; }
    if (isOp('*')) { pos++; return { k: 'star' }; }
    if (tk.t === 'id') {
      var w = String(tk.v).toLowerCase();
      if (w === 'true') { pos++; return { k: 'lit', v: true }; }
      if (w === 'false') { pos++; return { k: 'lit', v: false }; }
      if (w === 'null') { pos++; return { k: 'lit', v: null }; }
      if (peek(1) && peek(1).t === 'op' && peek(1).v === '(') {
        pos += 2;
        var args = [];
        if (isOp('*')) { pos++; args.push({ k: 'star' }); }
        else if (!isOp(')')) { do { args.push(parseExpr()); } while (eatOp(',')); }
        expectOp(')');
        return { k: 'fn', name: w, args: args };
      }
      var ref = qualified();
      return { k: 'col', table: ref.table || null, column: ref.column };
    }
    throw new Error('Unexpected token "' + tk.v + '"');
  }

  function parseSelect() {
    expectKw('select');
    var st = {
      type: 'select', distinct: eatKw('distinct'), cols: [], from: null, joins: [],
      where: null, groupBy: [], having: null, orderBy: [], limit: 0, offset: 0
    };
    do {
      var e = parseExpr();
      var alias = null;
      if (eatKw('as')) alias = ident();
      else if (peek() && peek().t === 'id' && !sqlIsKeyword(peek().v)) alias = ident();
      st.cols.push({ e: e, alias: alias });
    } while (eatOp(','));
    if (eatKw('from')) {
      st.from = { table: ident(), alias: null };
      if (eatKw('as')) st.from.alias = ident();
      else if (peek() && peek().t === 'id' && !sqlIsKeyword(peek().v)) st.from.alias = ident();
      for (;;) {
        var jt = null;
        if (isKw('left')) { pos++; eatKw('outer'); jt = 'left'; }
        else if (isKw('inner')) { pos++; jt = 'inner'; }
        else if (isKw('join')) jt = 'inner';
        if (!jt) break;
        expectKw('join');
        var join = { type: jt, table: ident(), alias: null, on: null };
        if (eatKw('as')) join.alias = ident();
        else if (peek() && peek().t === 'id' && !sqlIsKeyword(peek().v)) join.alias = ident();
        expectKw('on');
        join.on = parseExpr();
        st.joins.push(join);
      }
    }
    if (eatKw('where')) st.where = parseExpr();
    if (eatKw('group')) { expectKw('by'); do { st.groupBy.push(parseExpr()); } while (eatOp(',')); }
    if (eatKw('having')) st.having = parseExpr();
    if (eatKw('order')) {
      expectKw('by');
      do {
        var oe = parseExpr();
        var dir = 1;
        if (eatKw('desc')) dir = -1; else eatKw('asc');
        st.orderBy.push({ e: oe, dir: dir });
      } while (eatOp(','));
    }
    if (eatKw('limit')) st.limit = Number(next().v);
    if (eatKw('offset')) st.offset = Number(next().v);
    eatOp(';');
    return st;
  }

  function parseReturning() {
    if (isOp('*')) { pos++; return '*'; }
    var cols = [];
    do { cols.push(ident()); } while (eatOp(','));
    return cols;
  }

  function parseInsert() {
    expectKw('insert');
    expectKw('into');
    var st = { type: 'insert', table: ident(), columns: null, values: [], returning: null };
    if (isOp('(')) {
      pos++;
      st.columns = [];
      do { st.columns.push(ident()); } while (eatOp(','));
      expectOp(')');
    }
    if (!eatKw('values')) throw new Error('Only INSERT ... VALUES is supported');
    do {
      expectOp('(');
      var tuple = [];
      if (!isOp(')')) { do { tuple.push(parseExpr()); } while (eatOp(',')); }
      expectOp(')');
      st.values.push(tuple);
    } while (eatOp(','));
    if (eatKw('returning')) st.returning = parseReturning();
    eatOp(';');
    return st;
  }

  function parseUpdate() {
    expectKw('update');
    var st = { type: 'update', table: ident(), sets: [], where: null, returning: null };
    expectKw('set');
    do {
      var col = ident();
      expectOp('=');
      st.sets.push({ column: col, e: parseExpr() });
    } while (eatOp(','));
    if (eatKw('where')) st.where = parseExpr();
    if (eatKw('returning')) st.returning = parseReturning();
    eatOp(';');
    return st;
  }

  function parseDelete() {
    expectKw('delete');
    expectKw('from');
    var st = { type: 'delete', table: ident(), where: null, returning: null };
    if (eatKw('where')) st.where = parseExpr();
    if (eatKw('returning')) st.returning = parseReturning();
    eatOp(';');
    return st;
  }

  function parseCreate() {
    expectKw('create');
    eatKw('unique');
    expectKw('table');
    var st = { type: 'create', table: ident(), columns: [] };
    expectOp('(');
    do {
      var name = ident();
      var type = ident().toLowerCase();
      var col = { name: name, type: sqlType_(type) };
      if (eatKw('not')) { expectKw('null'); col.nullable = false; }
      if (eatKw('primary')) expectKw('key');
      if (eatKw('references')) {
        var rt = ident();
        var rc = 'id';
        if (isOp('(')) { pos++; rc = ident(); expectOp(')'); }
        col.ref = { table: rt, column: rc };
      }
      if (eatKw('default')) col.default = parseExpr();
      st.columns.push(col);
    } while (eatOp(','));
    expectOp(')');
    eatOp(';');
    return st;
  }

  function parseAlter() {
    expectKw('alter');
    expectKw('table');
    var st = { type: 'alter', table: ident(), ops: [] };
    do {
      if (eatKw('add')) {
        eatKw('column');
        var name = ident();
        st.ops.push({ op: 'add', column: { name: name, type: sqlType_(ident().toLowerCase()) } });
      } else if (eatKw('drop')) {
        eatKw('column');
        st.ops.push({ op: 'drop', column: ident() });
      } else throw new Error('Only ADD/DROP COLUMN is supported');
    } while (eatOp(','));
    eatOp(';');
    return st;
  }

  var first = String(peek().v || '').toLowerCase();
  if (first === 'select') return parseSelect();
  if (first === 'insert') return parseInsert();
  if (first === 'update') return parseUpdate();
  if (first === 'delete') return parseDelete();
  if (first === 'create') return parseCreate();
  if (first === 'alter') return parseAlter();
  if (first === 'drop') { pos++; expectKw('table'); var t = ident(); eatOp(';'); return { type: 'drop', table: t }; }
  if (first === 'show') { pos++; var what = ident().toLowerCase(); eatOp(';'); return { type: 'show', what: what }; }
  if (first === 'describe' || first === 'desc') { pos++; var tbl = ident(); eatOp(';'); return { type: 'describe', table: tbl }; }
  throw new Error('Unsupported statement: ' + first.toUpperCase());
}

function sqlIsKeyword(w) {
  return SQL_KEYWORDS.indexOf(String(w).toLowerCase()) >= 0;
}

function sqlType_(t) {
  if (/^(int|integer|bigint|numeric|decimal|real|double|float|number|serial)/.test(t)) return 'number';
  if (/^(bool|boolean)/.test(t)) return 'bool';
  if (/^(timestamp|date|time|datetime)/.test(t)) return 'timestamp';
  if (/^(json|jsonb|object|array)/.test(t)) return 'json';
  return 'text';
}

/* ---------------- executor ---------------- */

var SQL_AGGREGATES = { count: 1, sum: 1, avg: 1, min: 1, max: 1 };

/**
 * Runs one statement against a provider.
 *
 * provider = {
 *   tables() -> [{name, columns, read, write, rls, ownerField}]
 *   rows(table) -> [row]
 *   createTable(name, columns), dropTable(name), alterTable(name, ops)
 *   insert(table, rows) -> [row], update(table, match, patch) -> n,
 *   delete(table, match) -> n, scope(table) -> {field: value} | null,
 *   actor() -> string, checkRead(table), checkWrite(table)
 * }
 */
function sqlExec_(sql, provider) {
  var t0 = Date.now();
  var ast = sqlParse_(sql);
  var out;
  switch (ast.type) {
    case 'select': out = sqlRunSelect_(ast, provider); break;
    case 'insert': out = sqlRunInsert_(ast, provider); break;
    case 'update': out = sqlRunUpdate_(ast, provider); break;
    case 'delete': out = sqlRunDelete_(ast, provider); break;
    case 'create': out = sqlRunCreate_(ast, provider); break;
    case 'alter': out = sqlRunAlter_(ast, provider); break;
    case 'drop': out = sqlRunDrop_(ast, provider); break;
    case 'show': out = sqlRunShow_(ast, provider); break;
    case 'describe': out = sqlRunDescribe_(ast, provider); break;
    default: throw new Error('Unsupported statement type: ' + ast.type);
  }
  out.sql = String(sql).trim();
  out.ms = Date.now() - t0;
  return out;
}

function sqlRunShow_(ast, provider) {
  if (ast.what !== 'tables') throw new Error('SHOW ' + ast.what.toUpperCase() + ' is not supported');
  var tables = provider.tables().map(function (t) {
    return { table: t.name, columns: (t.columns || []).length, rls: t.rls !== false, read: t.read, write: t.write };
  });
  return { command: 'SHOW', rows: tables, rowCount: tables.length, columns: ['table', 'columns', 'rls', 'read', 'write'] };
}

function sqlRunDescribe_(ast, provider) {
  var meta = sqlTableMeta_(provider, ast.table);
  provider.checkRead(meta.name);
  var rows = (meta.columns || []).map(function (c) {
    return { column: c.name, type: c.type, nullable: c.nullable !== false, references: c.ref ? c.ref.table + '(' + c.ref.column + ')' : null };
  });
  return { command: 'DESCRIBE', table: meta.name, rows: rows, rowCount: rows.length, columns: ['column', 'type', 'nullable', 'references'] };
}

function sqlRunCreate_(ast, provider) {
  provider.requireAdmin();
  provider.createTable(ast.table, ast.columns);
  return { command: 'CREATE TABLE', table: ast.table, rows: [], rowCount: 0, columns: [] };
}

function sqlRunDrop_(ast, provider) {
  provider.requireAdmin();
  provider.dropTable(ast.table);
  return { command: 'DROP TABLE', table: ast.table, rows: [], rowCount: 0, columns: [] };
}

function sqlRunAlter_(ast, provider) {
  provider.requireAdmin();
  provider.alterTable(ast.table, ast.ops);
  return { command: 'ALTER TABLE', table: ast.table, rows: [], rowCount: 0, columns: [] };
}

function sqlRunInsert_(ast, provider) {
  var meta = sqlTableMeta_(provider, ast.table);
  provider.checkWrite(meta.name);
  var scope = provider.scope(meta.name, 'write');
  var cols = ast.columns;
  var built = ast.values.map(function (tuple) {
    var row = {};
    tuple.forEach(function (expr, i) {
      var name = cols ? cols[i] : null;
      if (!name) throw new Error('INSERT needs an explicit column list, or fewer values');
      row[name] = sqlEval_(expr, {});
    });
    if (scope) {
      Object.keys(scope).forEach(function (k) { row[k] = scope[k]; });
    }
    return row;
  });
  var created = provider.insert(meta.name, built);
  var rows = sqlApplyReturning_(created, ast.returning);
  return { command: 'INSERT', table: meta.name, rows: rows, rowCount: created.length, columns: rows.length ? Object.keys(rows[0]) : [] };
}

function sqlRunUpdate_(ast, provider) {
  var meta = sqlTableMeta_(provider, ast.table);
  provider.checkWrite(meta.name);
  var scope = provider.scope(meta.name, 'write');
  var match = function (row) {
    if (scope && !sqlRowInScope_(row, scope)) return false;
    return ast.where ? !!sqlEval_(ast.where, row) : true;
  };
  var changed = provider.update(meta.name, match, function (row) {
    var patch = {};
    ast.sets.forEach(function (s) { patch[s.column] = sqlEval_(s.e, row); });
    return patch;
  });
  var rows = sqlApplyReturning_(changed, ast.returning);
  return { command: 'UPDATE', table: meta.name, rows: rows, rowCount: changed.length, columns: rows.length ? Object.keys(rows[0]) : [] };
}

function sqlRunDelete_(ast, provider) {
  var meta = sqlTableMeta_(provider, ast.table);
  provider.checkWrite(meta.name);
  var scope = provider.scope(meta.name, 'write');
  var removed = provider.delete(meta.name, function (row) {
    if (scope && !sqlRowInScope_(row, scope)) return false;
    return ast.where ? !!sqlEval_(ast.where, row) : true;
  });
  var rows = sqlApplyReturning_(removed, ast.returning);
  return { command: 'DELETE', table: meta.name, rows: rows, rowCount: removed.length, columns: rows.length ? Object.keys(rows[0]) : [] };
}

function sqlApplyReturning_(rows, returning) {
  if (!returning) return [];
  if (returning === '*') return rows;
  return rows.map(function (r) {
    var o = {};
    returning.forEach(function (c) { o[c] = r[c]; });
    return o;
  });
}

function sqlRunSelect_(ast, provider) {
  var scopeRows = sqlBuildScope_(ast, provider);
  var rows = scopeRows;

  if (ast.where) rows = rows.filter(function (r) { return !!sqlEval_(ast.where, r); });

  var grouped = ast.groupBy.length > 0 || ast.cols.some(function (c) { return sqlHasAggregate_(c.e); });

  var projected = [];
  if (grouped) {
    var groups = {}, order = [];
    rows.forEach(function (r) {
      var key = ast.groupBy.length
        ? ast.groupBy.map(function (g) { return JSON.stringify(sqlEval_(g, r)); }).join('\u0001')
        : '\u0000';
      if (!groups[key]) { groups[key] = { rows: [], sample: r }; order.push(key); }
      groups[key].rows.push(r);
    });
    if (!order.length && !ast.groupBy.length) { groups['\u0000'] = { rows: [], sample: {} }; order.push('\u0000'); }
    order.forEach(function (key) {
      var g = groups[key];
      var ctx = merge_(g.sample, { __group: g.rows });
      if (ast.having && !sqlEval_(ast.having, ctx)) return;
      projected.push({ out: sqlProject_(ast.cols, ctx, g.sample), src: ctx });
    });
  } else {
    rows.forEach(function (r) {
      projected.push({ out: sqlProject_(ast.cols, r, r), src: r });
    });
  }

  if (ast.distinct) {
    var seen = {}, uniq = [];
    projected.forEach(function (p) {
      var k = JSON.stringify(p.out);
      if (seen[k]) return;
      seen[k] = 1;
      uniq.push(p);
    });
    projected = uniq;
  }

  if (ast.orderBy.length) {
    projected.sort(function (a, b) {
      for (var i = 0; i < ast.orderBy.length; i++) {
        var ob = ast.orderBy[i];
        var av = sqlOrderValue_(ob.e, a), bv = sqlOrderValue_(ob.e, b);
        if (av === bv) continue;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return (av < bv ? -1 : 1) * ob.dir;
      }
      return 0;
    });
  }

  var total = projected.length;
  var offset = Number(ast.offset || 0), limit = Number(ast.limit || 0);
  if (offset) projected = projected.slice(offset);
  if (limit > 0) projected = projected.slice(0, limit);

  var outRows = projected.map(function (p) { return p.out; });
  return {
    command: 'SELECT',
    rows: outRows,
    rowCount: outRows.length,
    total: total,
    columns: outRows.length ? Object.keys(outRows[0]) : sqlColumnNames_(ast.cols)
  };
}

function sqlOrderValue_(expr, pair) {
  if (expr.k === 'col' && !expr.table && pair.out && (expr.column in pair.out)) return pair.out[expr.column];
  if (expr.k === 'col' && pair.out) {
    var hit = Object.keys(pair.out).filter(function (k) { return k.toLowerCase() === expr.column.toLowerCase(); });
    if (hit.length) return pair.out[hit[0]];
  }
  return sqlEval_(expr, pair.src);
}

function sqlColumnNames_(cols) {
  return cols.map(function (c) {
    if (c.alias) return c.alias;
    if (c.e.k === 'col') return c.e.column;
    if (c.e.k === 'fn') return c.e.name;
    return '?column?';
  });
}

function sqlProject_(cols, ctx, src) {
  var out = {};
  cols.forEach(function (c, i) {
    if (c.e.k === 'star') {
      var star = sqlStar_(src);
      Object.keys(star).forEach(function (k) { out[k] = star[k]; });
      return;
    }
    var name = c.alias || (c.e.k === 'col' ? c.e.column : c.e.k === 'fn' ? c.e.name : 'col_' + (i + 1));
    out[name] = sqlEval_(c.e, ctx);
  });
  return out;
}

function sqlStar_(src) {
  var out = {};
  Object.keys(src).forEach(function (k) {
    if (k === '__group' || k.indexOf('.') >= 0) return;
    out[k] = src[k];
  });
  return out;
}

function sqlBuildScope_(ast, provider) {
  if (!ast.from) return [{}];
  var base = sqlTableMeta_(provider, ast.from.table);
  provider.checkRead(base.name);
  var baseAlias = ast.from.alias || base.name;
  var baseScope = provider.scope(base.name, 'read');

  var rows = provider.rows(base.name).filter(function (r) { return !baseScope || sqlRowInScope_(r, baseScope); })
    .map(function (r) { return sqlQualify_(r, baseAlias, base.name); });

  ast.joins.forEach(function (j) {
    var meta = sqlTableMeta_(provider, j.table);
    provider.checkRead(meta.name);
    var alias = j.alias || meta.name;
    var sc = provider.scope(meta.name, 'read');
    var side = provider.rows(meta.name).filter(function (r) { return !sc || sqlRowInScope_(r, sc); })
      .map(function (r) { return sqlQualify_(r, alias, meta.name); });
    var next = [];
    rows.forEach(function (left) {
      var hit = false;
      side.forEach(function (right) {
        var combined = merge_(left, right);
        if (sqlEval_(j.on, combined)) { next.push(combined); hit = true; }
      });
      if (!hit && j.type === 'left') {
        var nulls = {};
        (meta.columns || []).forEach(function (c) { nulls[alias + '.' + c.name] = null; });
        next.push(merge_(left, nulls));
      }
    });
    rows = next;
  });
  return rows;
}

function sqlQualify_(row, alias, table) {
  var out = {};
  Object.keys(row).forEach(function (k) {
    out[alias + '.' + k] = row[k];
    if (k.indexOf('.') < 0 && !(k in out)) out[k] = row[k];
  });
  out.__table = table;
  return out;
}

function sqlRowInScope_(row, scope) {
  return Object.keys(scope).every(function (k) {
    var v = row[k];
    if (v === undefined) v = row['__base.' + k];
    return v === scope[k];
  });
}

function sqlTableMeta_(provider, name) {
  var clean = String(name).replace(/^["`]|["`]$/g, '');
  var hit = provider.tables().filter(function (t) { return t.name === clean; })[0];
  if (!hit) throw new Error('Relation "' + clean + '" does not exist');
  return hit;
}

function sqlHasAggregate_(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.k === 'fn' && SQL_AGGREGATES[e.name]) return true;
  var kids = [e.e, e.l, e.r, e.lo, e.hi];
  for (var i = 0; i < kids.length; i++) if (kids[i] && sqlHasAggregate_(kids[i])) return true;
  if (e.list) for (var j = 0; j < e.list.length; j++) if (sqlHasAggregate_(e.list[j])) return true;
  if (e.args) for (var k = 0; k < e.args.length; k++) if (sqlHasAggregate_(e.args[k])) return true;
  return false;
}

function sqlEval_(e, row) {
  if (!e) return null;
  switch (e.k) {
    case 'lit': return e.v;
    case 'col': {
      if (e.table) {
        var qk = e.table + '.' + e.column;
        if (qk in row) return row[qk];
        return null;
      }
      if (e.column in row) return row[e.column];
      var suffix = '.' + e.column;
      var keys = Object.keys(row);
      for (var i = 0; i < keys.length; i++) if (keys[i].slice(-suffix.length) === suffix) return row[keys[i]];
      return null;
    }
    case 'star': return null;
    case 'neg': return -Number(sqlEval_(e.e, row));
    case 'not': return !sqlEval_(e.e, row);
    case 'isnull': {
      var v = sqlEval_(e.e, row);
      var isNull = v === null || v === undefined;
      return e.neg ? !isNull : isNull;
    }
    case 'between': {
      var t = sqlEval_(e.e, row);
      return t >= sqlEval_(e.lo, row) && t <= sqlEval_(e.hi, row);
    }
    case 'in': {
      var val = sqlEval_(e.e, row);
      return e.list.some(function (x) { return sqlEval_(x, row) === val; });
    }
    case 'bin': return sqlBinary_(e.op, sqlEval_(e.l, row), sqlEval_(e.r, row));
    case 'fn': return sqlCall_(e, row);
    default: throw new Error('Cannot evaluate expression kind ' + e.k);
  }
}

function sqlBinary_(op, a, b) {
  switch (op) {
    case 'and': return !!a && !!b;
    case 'or': return !!a || !!b;
    case '=': return sqlEq_(a, b);
    case '!=': case '<>': return !sqlEq_(a, b);
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
    case '+': return Number(a) + Number(b);
    case '-': return Number(a) - Number(b);
    case '*': return Number(a) * Number(b);
    case '/': return Number(b) === 0 ? null : Number(a) / Number(b);
    case '%': return Number(a) % Number(b);
    case '||': return String(a === null || a === undefined ? '' : a) + String(b === null || b === undefined ? '' : b);
    case 'like': return sqlLike_(a, b);
    case 'notlike': return !sqlLike_(a, b);
    default: throw new Error('Unsupported operator ' + op);
  }
}

function sqlEq_(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
}

function sqlLike_(value, pattern) {
  if (value === null || value === undefined) return false;
  var rx = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
  return new RegExp('^' + rx + '$', 'i').test(String(value));
}

function sqlCall_(e, row) {
  var name = e.name;
  if (SQL_AGGREGATES[name]) {
    var group = row.__group || [row];
    var vals = group.map(function (r) {
      return e.args.length && e.args[0].k !== 'star' ? sqlEval_(e.args[0], r) : r;
    }).filter(function (v) { return v !== null && v !== undefined; });
    if (name === 'count') return e.args.length && e.args[0].k === 'star' ? group.length : vals.length;
    if (!vals.length) return null;
    if (name === 'sum') return vals.reduce(function (s, v) { return s + Number(v); }, 0);
    if (name === 'avg') return vals.reduce(function (s, v) { return s + Number(v); }, 0) / vals.length;
    if (name === 'min') return vals.reduce(function (m, v) { return v < m ? v : m; });
    if (name === 'max') return vals.reduce(function (m, v) { return v > m ? v : m; });
  }
  var args = e.args.map(function (a) { return sqlEval_(a, row); });
  switch (name) {
    case 'lower': return args[0] === null ? null : String(args[0]).toLowerCase();
    case 'upper': return args[0] === null ? null : String(args[0]).toUpperCase();
    case 'trim': return args[0] === null ? null : String(args[0]).trim();
    case 'length': return args[0] === null ? null : String(args[0]).length;
    case 'abs': return Math.abs(Number(args[0]));
    case 'round': return args.length > 1 ? Number(Number(args[0]).toFixed(Number(args[1]))) : Math.round(Number(args[0]));
    case 'floor': return Math.floor(Number(args[0]));
    case 'ceil': return Math.ceil(Number(args[0]));
    case 'coalesce': for (var i = 0; i < args.length; i++) if (args[i] !== null && args[i] !== undefined) return args[i]; return null;
    case 'nullif': return sqlEq_(args[0], args[1]) ? null : args[0];
    case 'concat': return args.join('');
    case 'now': return new Date().toISOString();
    case 'json_extract': {
      if (args[0] === null || args[0] === undefined) return null;
      var v = typeof args[0] === 'string' ? JSON.parse(args[0]) : args[0];
      return String(args[1]).split('.').reduce(function (o, k) { return o === null || o === undefined ? undefined : o[k]; }, v);
    }
    default: throw new Error('Unknown function ' + name.toUpperCase() + '()');
  }
}

/* ---------------- Apps Script adapter ---------------- */

/**
 * Runs SQL for a project under the caller's role. Row policies are applied the
 * same way the REST actions apply them: trusted roles see everything, a signed
 * in user is scoped to its own rows where the policy says "own".
 */
function sqlRun_(pid, sql, ctx) {
  var cache = {};
  var role = (ctx && ctx.role) || 'anon';

  function rowsOf(name) {
    if (!cache[name]) cache[name] = tableRows_(pid, name);
    return cache[name];
  }

  var provider = {
    tables: function () { return tablesAll_(pid); },
    rows: function (name) { return rowsOf(name).slice(); },
    requireAdmin: function () {
      if (!TRUSTED_ROLES[role]) throw new Error('Forbidden: only developers and service keys can change the schema');
    },
    checkRead: function (name) {
      if (!canRead_(pid, name, ctx)) {
        var m = tableMeta_(pid, name);
        throw new Error('Forbidden: cannot read "' + name + '" (role=' + role + ' read=' + (m.read || 'auth') + ')');
      }
    },
    checkWrite: function (name) {
      if (!canWrite_(pid, name, ctx)) throw new Error('Forbidden: cannot write "' + name + '"');
    },
    scope: function (name, mode) {
      if (TRUSTED_ROLES[role]) return null;
      var meta = tableMeta_(pid, name);
      var policy = mode === 'write' ? (meta.write || 'own') : (meta.read || 'auth');
      if (policy !== 'own') return null;
      if (role !== 'user') throw new Error('Forbidden: this table only exposes the caller\'s own rows');
      var scope = {};
      scope[meta.ownerField || OWNER_FIELD] = actorOf_(ctx);
      return scope;
    },
    createTable: function (name, columns) {
      tableCreate_(pid, name, columns, { read: 'auth', write: 'own' });
      cache = {};
      return tablesAll_(pid);
    },
    dropTable: function (name) {
      tableDrop_(pid, name);
      delete cache[name];
    },
    alterTable: function (name, ops) {
      var add = ops.filter(function (o) { return o.op === 'add'; }).map(function (o) { return o.column; });
      var drop = ops.filter(function (o) { return o.op === 'drop'; }).map(function (o) { return o.column; });
      if (add.length) tableAlter_(pid, name, { columns: (tableMeta_(pid, name).columns || []).concat(add) });
      drop.forEach(function (col) { tableAlter_(pid, name, { drop: col }); });
      cache = {};
    },
    insert: function (name, rows) {
      var res = rowsInsert_(pid, name, rows, actorOf_(ctx));
      var all = tableRows_(pid, name);
      var byId = {};
      all.forEach(function (r) { byId[r.id] = r; });
      var created = res.ids.map(function (id) { return byId[id]; });
      cache[name] = all;
      return created;
    },
    update: function (name, match, patchFn) {
      var lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try {
        var rows = tableRows_(pid, name), changed = [];
        rows = rows.map(function (r) {
          if (!match(r)) return r;
          var patch = patchFn(r);
          var next = coerceRow_(pid, name, merge_(r, patch));
          next.id = r.id;
          next._created = r._created;
          next._updated = now_();
          next._owner = r._owner;
          changed.push(next);
          return next;
        });
        if (changed.length) {
          tableRowsSave_(pid, name, rows);
          eventsAppend_(pid, name, 'update', changed.map(function (r) { return r.id; }));
        }
        cache[name] = rows;
        return changed;
      } finally { lock.releaseLock(); }
    },
    delete: function (name, match) {
      var lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try {
        var rows = tableRows_(pid, name), removed = [];
        var kept = rows.filter(function (r) {
          if (!match(r)) return true;
          removed.push(r);
          return false;
        });
        if (removed.length) {
          tableRowsSave_(pid, name, kept);
          eventsAppend_(pid, name, 'delete', removed.map(function (r) { return r.id; }));
        }
        cache[name] = kept;
        return removed;
      } finally { lock.releaseLock(); }
    },
    actor: function () { return actorOf_(ctx); }
  };

  return sqlExec_(sql, provider);
}

/** Splits a script of several statements; returns the statements. */
function sqlSplit_(script) {
  var out = [], buf = '', i = 0, s = String(script), inStr = false, q = '';
  while (i < s.length) {
    var c = s[i];
    if (inStr) {
      buf += c;
      if (c === q) {
        if (s[i + 1] === q) { buf += s[i + 1]; i += 2; continue; }
        inStr = false;
      }
      i++;
      continue;
    }
    if (c === "'" || c === '"') { inStr = true; q = c; buf += c; i++; continue; }
    if (c === ';') { if (buf.trim()) out.push(buf.trim()); buf = ''; i++; continue; }
    buf += c;
    i++;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
