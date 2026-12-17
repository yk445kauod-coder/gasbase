/**
 * melonBase — hosted MCP endpoint.
 *
 * Speaks JSON-RPC 2.0 over HTTP (Streamable HTTP, JSON response mode) so any
 * MCP client can point at https://melonbase.pages.dev/mcp/<project> with the
 * project's service key and get the same tool surface as the local server.
 */

const P = (o) => ({ type: 'object', properties: o.props, required: o.required || [], additionalProperties: true });
const S = (desc) => ({ type: 'string', description: desc });
const N = (desc) => ({ type: 'number', description: desc });
const A = (desc, items) => ({ type: 'array', description: desc, items: items || {} });
const O = (desc) => ({ type: 'object', description: desc });

const T = (name, description, props, required, action, map, run) => ({
  name, description, action, map, run,
  inputSchema: P({ props, required }),
});

/* helpers the derived tools share */
const colsOf = (t) => ((t && t.columns) || []).map((c) => (typeof c === 'string' ? { name: c, type: 'text' } : c));
const tsType = (t) => ({ number: 'number', boolean: 'boolean', json: 'unknown', date: 'string', text: 'string' }[t] || 'string');
const idOf = (r) => (r && (r.id || r._id)) || null;

const MCP_TOOLS = [
  /* schema + sql */
  T('mb_list_projects', 'Every project this key can see.', {}, [], 'projects'),
  T('mb_create_project', 'Create a project with anon + service keys.', { name: S('Project name') }, ['name'], 'projectCreate'),
  T('mb_list_tables', 'Schema of every table: columns, types, policies, row counts.', {}, [], 'tables'),
  T('mb_create_table', 'Create a table.', {
    table: S('Table name'), columns: A('Columns: [{name, type}]'),
    read: S('public | auth | own | service'), write: S('auth | own | service'),
  }, ['table', 'columns'], 'tableCreate', (a) => ({ table: a.table, columns: a.columns, read: a.read || 'public', write: a.write || 'auth' })),
  T('mb_describe_table', 'Columns, types and policies of one table.', { table: S('Table name') }, ['table'], null, null,
    async (a, api) => {
      const list = await api('tables');
      const t = (list || []).find((x) => x.name === a.table);
      if (!t) throw new Error('Unknown table: ' + a.table);
      return { table: t.name, columns: colsOf(t), read: t.read, write: t.write, rows: t.rows, foreignKeys: t.foreignKeys || [] };
    }),
  T('mb_alter_table', 'Add or drop a column in place.', {
    table: S('Table name'), add: A('Columns to add: [{name, type}]'), drop: A('Column names to drop'),
  }, ['table'], 'tableAlter'),
  T('mb_drop_table', 'Drop a table and its rows.', { table: S('Table name') }, ['table'], 'tableDrop'),
  T('mb_sql', 'Run SQL: SELECT/JOIN/GROUP BY/HAVING, INSERT/UPDATE/DELETE with RETURNING, DDL.', {
    sql: S('One statement, or several separated by ;'),
  }, ['sql'], 'sql'),
  T('mb_sql_preview', 'Which tables a statement touches, before running it.', { sql: S('SQL statement') }, ['sql'], 'sqlPreview'),
  T('mb_generate_types', 'TypeScript interfaces for every table.', {}, [], null, null, async (a, api) => {
    const list = await api('tables');
    const out = (list || []).map((t) => {
      const name = String(t.name).replace(/[^A-Za-z0-9_]/g, '_');
      const iface = name.charAt(0).toUpperCase() + name.slice(1);
      const fields = colsOf(t).map((c) => `  ${c.name}${c.type === 'json' ? '?' : ''}: ${tsType(c.type)};`).join('\n');
      const hasId = colsOf(t).some((c) => c.name === 'id');
      return `export interface ${iface} {\n${hasId ? '' : '  id: string;\n'}  _created?: string;\n${fields}\n}`;
    });
    return { typescript: out.join('\n\n') };
  }),

  /* rows */
  T('mb_query_rows', 'Filter, order and page rows.', {
    table: S('Table name'), where: O('Filter object; operators gt/gte/lt/lte/ne/in/contains'),
    order: S('e.g. -createdAt'), limit: N('Page size'), offset: N('Skip'),
  }, ['table'], 'rows'),
  T('mb_insert_rows', 'Insert one row or a batch.', {
    table: S('Table name'), rows: A('Rows to insert'),
  }, ['table', 'rows'], 'rowInsert'),
  T('mb_upsert_rows', 'Insert or merge on a key column — safe to re-run.', {
    table: S('Table name'), rows: A('Rows'), key: S('Column to match on (default id)'),
  }, ['table', 'rows'], null, null, async (a, api) => {
    const key = a.key || 'id';
    const out = { inserted: 0, updated: 0 };
    for (const row of a.rows || []) {
      if (row[key] === undefined) { await api('rowInsert', { table: a.table, rows: [row] }); out.inserted++; continue; }
      const found = await api('rows', { table: a.table, where: { [key]: row[key] }, limit: 1 });
      const hit = (found && found.rows && found.rows[0]) || null;
      if (hit) { await api('rowUpdate', { table: a.table, id: idOf(hit), patch: row }); out.updated++; }
      else { await api('rowInsert', { table: a.table, rows: [row] }); out.inserted++; }
    }
    return out;
  }),
  T('mb_update_row', 'Patch one row by id.', {
    table: S('Table name'), id: S('Row id'), patch: O('Fields to change'),
  }, ['table', 'id', 'patch'], 'rowUpdate'),
  T('mb_update_where', 'Patch every matching row.', {
    table: S('Table name'), where: O('Filter'), patch: O('Fields to change'),
  }, ['table', 'where', 'patch'], 'rowUpdateWhere'),
  T('mb_delete_row', 'Delete one row by id.', { table: S('Table name'), id: S('Row id') }, ['table', 'id'], 'rowDelete'),
  T('mb_delete_where', 'Delete every matching row, returning what was removed.', {
    table: S('Table name'), where: O('Filter'),
  }, ['table', 'where'], 'rowDeleteWhere'),
  T('mb_count_rows', 'Count rows, optionally grouped.', {
    table: S('Table name'), where: O('Filter'), groupBy: S('Column'),
  }, ['table'], null, null, async (a, api) => {
    if (a.groupBy) return api('sql', { sql: `select ${a.groupBy}, count(*) as n from ${a.table} group by ${a.groupBy} order by n desc` });
    const r = await api('rows', { table: a.table, limit: 1, where: a.where });
    return { count: (r && r.total) || 0 };
  }),
  T('mb_aggregate', 'sum / avg / min / max / count, optionally grouped.', {
    table: S('Table name'), fn: S('sum | avg | min | max | count'), column: S('Column'), groupBy: S('Column'), where: O('Filter'),
  }, ['table', 'fn'], null, null, async (a, api) => {
    const fn = String(a.fn || 'count').toLowerCase();
    if (['sum', 'avg', 'min', 'max', 'count'].indexOf(fn) < 0) throw new Error('fn must be sum/avg/min/max/count');
    const expr = fn === 'count' ? 'count(*)' : fn + '(' + a.column + ')';
    const group = a.groupBy ? a.groupBy + ', ' : '';
    const tail = a.groupBy ? ' group by ' + a.groupBy + ' order by 2 desc' : '';
    return api('sql', { sql: `select ${group}${expr} as v from ${a.table}${tail}` });
  }),
  T('mb_search', 'Text search across chosen columns.', {
    table: S('Table name'), q: S('Search text'), columns: A('Columns to search'),
  }, ['table', 'q'], null, null, async (a, api) => {
    const list = await api('tables');
    const t = (list || []).find((x) => x.name === a.table);
    const cols = (a.columns && a.columns.length ? a.columns : colsOf(t).map((c) => c.name));
    const hits = [];
    for (const c of cols) {
      const r = await api('rows', { table: a.table, where: { [c]: { contains: a.q } }, limit: 50 });
      (r.rows || []).forEach((row) => { if (!hits.some((h) => idOf(h) === idOf(row))) hits.push(row); });
    }
    return { rows: hits, total: hits.length, searched: cols };
  }),

  /* storage */
  T('mb_create_bucket', 'Create an object bucket.', { bucket: S('Bucket name'), public: { type: 'boolean', description: 'Serve objects without a key' } }, ['bucket'], 's3BucketCreate'),
  T('mb_list_buckets', 'Buckets with object counts and bytes.', {}, [], 's3Buckets'),
  T('mb_delete_bucket', 'Delete a bucket and its objects.', { bucket: S('Bucket name') }, ['bucket'], 's3BucketDelete'),
  T('mb_put_object', 'Upload text or base64 bytes as an object.', {
    bucket: S('Bucket'), key: S('Object key, may contain slashes'),
    text: S('UTF-8 body'), dataBase64: S('Base64 body'), contentType: S('MIME type'),
  }, ['bucket', 'key'], 's3Put', (a) => ({ bucket: a.bucket, objectKey: a.key, text: a.text, dataBase64: a.dataBase64, contentType: a.contentType })),
  T('mb_get_object', 'Read an object (base64).', { bucket: S('Bucket'), key: S('Key') }, ['bucket', 'key'], 's3Get', (a) => ({ bucket: a.bucket, objectKey: a.key })),
  T('mb_head_object', 'Object metadata without the body.', { bucket: S('Bucket'), key: S('Key') }, ['bucket', 'key'], 's3Head', (a) => ({ bucket: a.bucket, objectKey: a.key })),
  T('mb_list_objects', 'List keys by prefix; a delimiter collapses folders.', {
    bucket: S('Bucket'), prefix: S('Prefix'), delimiter: S('e.g. /'), limit: N('Max keys'),
  }, ['bucket'], 's3List', (a) => ({ bucket: a.bucket, prefix: a.prefix || '', delimiter: a.delimiter || '', limit: a.limit || 100 })),
  T('mb_copy_object', 'Copy an object.', {
    bucket: S('Source bucket'), key: S('Source key'), toKey: S('Destination key'), toBucket: S('Destination bucket'),
  }, ['bucket', 'key', 'toKey'], 's3Copy', (a) => ({ bucket: a.bucket, objectKey: a.key, toBucket: a.toBucket || a.bucket, toKey: a.toKey })),
  T('mb_delete_object', 'Delete one object or a list of keys.', {
    bucket: S('Bucket'), key: S('Key'), keys: A('Keys'),
  }, ['bucket'], 's3Delete', (a) => ({ bucket: a.bucket, objectKey: a.key, keys: a.keys })),
  T('mb_presign', 'Time-limited URL for a browser.', {
    bucket: S('Bucket'), key: S('Key'), op: S('get | put'), ttl: N('Seconds (default 900)'),
  }, ['bucket', 'key'], 's3Presign', (a) => ({ bucket: a.bucket, objectKey: a.key, op: a.op || 'get', ttl: a.ttl || 900 })),
  T('mb_storage_stat', 'Buckets, objects and bytes.', {}, [], 's3Stat'),

  /* realtime */
  T('mb_snapshot', 'Rows plus the cursor to start watching from.', {
    tables: S('Comma-separated tables'), limit: N('Rows per table'),
  }, [], 'rtSnapshot', (a) => ({ tables: a.tables, limit: a.limit || 200 })),
  T('mb_watch', 'Long-poll: returns as soon as a row changes, or after the wait.', {
    since: N('Cursor'), wait: N('Seconds (1-25)'), tables: S('Comma-separated tables'),
  }, ['since'], 'rtPoll', (a) => ({ since: a.since || 0, wait: a.wait || 20, tables: a.tables })),
  T('mb_changes', 'Non-blocking read of the change feed.', {
    since: N('Cursor'), tables: S('Comma-separated tables'),
  }, ['since'], 'rtChanges', (a) => ({ since: a.since || 0, tables: a.tables })),

  /* auth, sites, files, meta */
  T('mb_create_user', 'End user with email + password.', {
    email: S('Email'), password: S('Password'), name: S('Display name'),
  }, ['email', 'password'], 'userCreate'),
  T('mb_list_users', 'End users of the project.', {}, [], 'users'),
  T('mb_publish_site', 'Publish an HTML page as a site.', {
    path: S('e.g. index.html'), html: S('HTML'), title: S('Page title'),
  }, ['html'], 'sitePut', (a) => ({ path: a.path || 'index.html', html: a.html, title: a.title })),
  T('mb_list_sites', 'Published paths.', {}, [], 'siteList'),
  T('mb_upload_file', 'Upload a file into Drive (base64).', {
    name: S('File name'), mimeType: S('MIME'), dataBase64: S('Base64'), folder: S('Folder'),
  }, ['name', 'dataBase64'], 'upload'),
  T('mb_list_files', 'Files and folders with sizes.', { folder: S('Folder') }, [], 'files'),
  T('mb_bootstrap', 'Tables + a first published page in one call.', {
    tables: A('Tables: [{name, columns}]'), page: S('Page HTML'), bucket: S('Bucket name'),
  }, [], null, null, async (a, api) => {
    const made = [];
    for (const t of a.tables || []) {
      await api('tableCreate', { table: t.name, columns: t.columns, read: t.read || 'public', write: t.write || 'auth' });
      made.push(t.name);
    }
    let bucket = null;
    if (a.bucket) { await api('s3BucketCreate', { bucket: a.bucket }); bucket = a.bucket; }
    let page = null;
    if (a.page) page = (await api('sitePut', { path: 'index.html', html: a.page })).path;
    return { tables: made, bucket, page };
  }),
  /* Google services the deployment already holds scopes for */
  T('mb_send_email', 'Send an email from the owner account (Gmail quota applies).', {
    to: S('Recipient'), subject: S('Subject'), body: S('Plain body'), html: S('HTML body'), cc: S('CC'), bcc: S('BCC'),
  }, ['to', 'subject'], 'sendEmail'),
  T('mb_create_event', 'Create a Calendar event; guests get invites.', {
    title: S('Title'), start: S('ISO start'), end: S('ISO end'), description: S('Notes'), location: S('Where'), guests: S('Comma-separated emails'),
  }, ['title', 'start'], 'createEvent'),
  T('mb_create_doc', 'Create a Google Doc in the project folder.', {
    title: S('Title'), content: S('Text, one paragraph per line'), public: { type: 'boolean', description: 'Anyone with the link can view' },
  }, ['title'], 'createDoc'),
  T('mb_sheet_append', 'Append rows to the project spreadsheet.', {
    title: S('Sheet name'), rows: A('Rows: arrays or objects'),
  }, ['rows'], 'sheetAppend'),
  T('mb_sheet_read', 'Read the project spreadsheet.', {
    title: S('Sheet name'), range: S('A1 notation'),
  }, [], 'sheetRead'),

  T('mb_export_project', 'Full JSON snapshot.', {}, [], 'projectExport'),
  T('mb_import_project', 'Restore a snapshot.', { dump: O('Snapshot') }, ['dump'], 'projectImport'),
  T('mb_api_reference', 'The whole HTTP API as text.', {}, [], null, null, async (a, api) => {
    const t = await api('tables');
    return {
      endpoint: 'POST https://melonbase.pages.dev/api  {action, payload, token}',
      actions: ['rows', 'rowInsert', 'rowUpdate', 'rowDelete', 'tables', 'tableCreate', 'tableAlter', 'tableDrop',
        'sql', 's3Buckets', 's3Put', 's3Get', 's3List', 's3Delete', 's3Presign', 'rtSnapshot', 'rtPoll', 'rtChanges',
        'users', 'userCreate', 'sitePut', 'siteList', 'files', 'upload', 'sendEmail', 'createEvent', 'createDoc',
        'sheetAppend', 'sheetRead', 'projectExport', 'projectImport'],
      tables: (t || []).map((x) => x.name),
      note: 'Service keys bypass row policies; anon keys are subject to them.',
    };
  }),
  T('mb_guide', 'Short guides: sql, storage, realtime, rls, mcp.', { topic: S('Guide name') }, [], 'guide'),
];

const GUIDES = {
  sql: [
    '# SQL',
    'SELECT with DISTINCT, JOIN / LEFT JOIN, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT/OFFSET and aliases.',
    'INSERT (multi-row VALUES), UPDATE ... SET, DELETE ... RETURNING.',
    'DDL: CREATE TABLE, ALTER TABLE ADD/DROP COLUMN, DROP TABLE, SHOW TABLES, DESCRIBE <table>.',
    'Policies and validation are identical to the REST actions — SQL is another door into the same store.',
    "Example: select u.name, count(n.id) as notes from users u left join notes n on n.owner = u.id group by u.name order by notes desc limit 10;",
  ].join('\n'),
  storage: [
    '# Object storage',
    'Buckets hold objects; keys may contain slashes. Every object carries an ETag and a content type.',
    'Write: mb_put_object {bucket, key, text|dataBase64, contentType}.',
    'Read: mb_get_object (base64) or mb_head_object (metadata). List: mb_list_objects {prefix, delimiter}.',
    'Browser access: mb_presign {bucket, key, op, ttl} returns a signed URL that expires on its own.',
  ].join('\n'),
  realtime: [
    '# Real-time',
    '1. mb_snapshot -> {tables, cursor}.',
    '2. mb_watch {since: cursor, wait: 20} -> {events, cursor}; an empty event list means the wait elapsed, keep polling.',
    'Events look like {seq, ts, table, op, ids}. Apply them to the local copy; never re-read the whole table.',
  ].join('\n'),
  rls: [
    '# Row policies',
    'Each table has read and write policies.',
    'read: public | auth | own | service',
    'write: auth | own | service',
    'own stamps _owner on insert and filters on read/write. Service keys bypass both.',
  ].join('\n'),
  mcp: [
    '# MCP',
    'Hosted: POST https://melonbase.pages.dev/mcp/<project> with Authorization: Bearer <service key>.',
    'Local: node melonbase-mcp/index.js with MELONBASE_URL, MELONBASE_PROJECT, MELONBASE_KEY.',
    'Resources: melonbase://schema and melonbase://guide/<topic>.',
    'Prompts: build-app, add-realtime, migrate-data.',
  ].join('\n'),
};

const MCP_PROMPTS = [
  {
    name: 'build-app',
    description: 'Model the data, then build the page, against this project.',
    arguments: [{ name: 'idea', description: 'What the app should do', required: true }],
    messages: (a) => [
      { role: 'user', content: { type: 'text', text: `Build this on melonBase: ${a.idea || 'a small app'}.\n\n1. mb_list_tables, then mb_create_table for each entity (text/number/boolean/date/json columns, sensible read/write policies).\n2. mb_insert_rows with a few realistic rows.\n3. mb_publish_site with one self-contained HTML page that calls the API with the anon key.\n4. Report the site path and one example query.` } },
    ],
  },
  {
    name: 'add-realtime',
    description: 'Make an existing page update itself as rows change.',
    arguments: [{ name: 'tables', description: 'Tables to watch', required: true }],
    messages: (a) => [
      { role: 'user', content: { type: 'text', text: `Add live updates for: ${a.tables || 'all tables'}.\n\n1. mb_snapshot {tables} for the initial rows and cursor.\n2. Loop mb_watch {since: cursor, wait: 20}; apply insert/update/delete by id.\n3. Keep one request in flight, never poll faster than the wait.\n4. Show a small "connected" indicator that flips when a poll times out.` } },
    ],
  },
  {
    name: 'migrate-data',
    description: 'Load an existing dataset into the project.',
    arguments: [{ name: 'source', description: 'Where the data comes from', required: false }],
    messages: (a) => [
      { role: 'user', content: { type: 'text', text: `Migrate data from ${a.source || 'the source I describe'} into this project.\n\n1. mb_list_tables to see what exists.\n2. Create the missing tables with types that fit the data.\n3. Insert in batches of 100 with mb_insert_rows; use mb_upsert_rows so a re-run is safe.\n4. Verify with mb_count_rows and mb_sql aggregates, then report the counts.` } },
    ],
  },
];

export const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function mcpAuth(request, url, project) {
  const auth = request.headers.get('authorization') || '';
  const key = (auth.replace(/^Bearer\s+/i, '') || request.headers.get('x-mb-key') || url.searchParams.get('key') || '').trim();
  const proj = (project || request.headers.get('x-mb-project') || url.searchParams.get('project') || '').trim();
  return { key, project: proj };
}

export async function handleMcp(url, request, ctx) {
  const { call, json, fail, CORS } = ctx;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...CORS, 'access-control-allow-headers': 'content-type, authorization, x-mb-key, x-mb-project, mcp-protocol-version, mcp-session-id' } });
  }
  const seg = url.pathname.replace(/^\/mcp\/?/, '').split('/')[0];
  const { key, project } = mcpAuth(request, url, seg);

  if (request.method === 'GET') {
    return new Response(
      'melonBase MCP endpoint\n\n' +
      'POST JSON-RPC 2.0 here with Authorization: Bearer <service key>.\n' +
      'Project: /mcp/<project> or the x-mb-project header.\n' +
      'Methods: initialize, tools/list, tools/call, resources/list, resources/read, prompts/list, prompts/get.\n',
      { headers: { 'content-type': 'text/plain; charset=utf-8', ...CORS } }
    );
  }
  if (request.method !== 'POST') return fail('Use POST', 405);

  let body;
  try { body = await request.json(); } catch { return json(rpcErr(null, -32700, 'Parse error')); }
  if (!project) return json(rpcErr(null, -32000, 'Missing project: use /mcp/<project> or x-mb-project'));
  if (!key) return json(rpcErr(null, -32001, 'Missing key: Authorization: Bearer <service key>'));

  const callApi = async (action, payload) => {
    /* the project key travels as apikey, exactly like the /api bridge */
    const r = await call(action, { ...(payload || {}), project, apikey: key }, null);
    if (!r.ok) throw new Error(r.error || 'API error');
    return r.data;
  };

  const one = async (msg) => {
    const { id, method, params } = msg || {};
    try {
      switch (method) {
        case 'initialize':
          return rpcOk(id, {
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
            serverInfo: { name: 'melonbase', version: '0.4.0' },
            instructions: 'melonBase is a Postgres-like store on Google Drive. Read melonbase://schema first, then use mb_sql or the row tools.',
          });
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          return rpcOk(id, {});
        case 'tools/list':
          return rpcOk(id, {
            tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
          });
        case 'tools/call': {
          const name = params && params.name;
          const args = (params && params.arguments) || {};
          const tool = MCP_TOOLS.find((t) => t.name === name);
          if (!tool) return rpcErr(id, -32602, 'Unknown tool: ' + name);
          try {
            if (tool.name === 'mb_guide') {
              const g = GUIDES[args.topic || 'sql'] || GUIDES.sql;
              return rpcOk(id, { content: [{ type: 'text', text: g }] });
            }
            if (tool.name === 'mb_sql_preview') {
              const tables = await callApi('tables');
              const text = String(args.sql || '').toLowerCase();
              const touched = (tables || []).map((t) => t.name).filter((n) => text.indexOf(n) >= 0);
              return rpcOk(id, { content: [{ type: 'text', text: JSON.stringify({ touches: touched }) }] });
            }
            const data = tool.run
              ? await tool.run(args, callApi)
              : await callApi(tool.action, tool.map ? tool.map(args) : args);
            return rpcOk(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] });
          } catch (e) {
            return rpcOk(id, { content: [{ type: 'text', text: String(e.message || e) }], isError: true });
          }
        }
        case 'resources/list':
          return rpcOk(id, {
            resources: [
              { uri: 'melonbase://schema', name: 'Project schema', mimeType: 'application/json', description: 'Live tables, columns and policies' },
              ...Object.keys(GUIDES).map((g) => ({
                uri: 'melonbase://guide/' + g, name: 'Guide: ' + g, mimeType: 'text/markdown',
                description: 'How ' + g + ' works on melonBase',
              })),
            ],
          });
        case 'resources/read': {
          const uri = (params && params.uri) || '';
          if (uri === 'melonbase://schema') {
            const data = await callApi('tables');
            return rpcOk(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 1) }] });
          }
          const g = uri.replace('melonbase://guide/', '');
          if (GUIDES[g]) return rpcOk(id, { contents: [{ uri, mimeType: 'text/markdown', text: GUIDES[g] }] });
          return rpcErr(id, -32602, 'Unknown resource: ' + uri);
        }
        case 'prompts/list':
          return rpcOk(id, { prompts: MCP_PROMPTS.map((p) => ({ name: p.name, description: p.description, arguments: p.arguments })) });
        case 'prompts/get': {
          const p = MCP_PROMPTS.find((x) => x.name === ((params && params.name) || ''));
          if (!p) return rpcErr(id, -32602, 'Unknown prompt');
          return rpcOk(id, { description: p.description, messages: p.messages((params && params.arguments) || {}) });
        }
        default:
          return rpcErr(id, -32601, 'Method not found: ' + method);
      }
    } catch (e) {
      return rpcErr(id, -32603, String(e.message || e));
    }
  };

  if (Array.isArray(body)) {
    const out = [];
    for (const m of body) {
      const r = await one(m);
      if (r) out.push(r);
    }
    return json(out);
  }
  const r = await one(body);
  return r ? json(r) : new Response(null, { status: 202, headers: CORS });
}
