/**
 * Agent-first surface: everything an AI agent needs to drive gasBase.
 */

var MCP_TOOLS = [
  { name: 'mb_list_projects', desc: 'All projects' },
  { name: 'mb_create_project', desc: 'Create a project and its keys' },
  { name: 'mb_list_tables', desc: 'Project tables' },
  { name: 'mb_create_table', desc: 'Create a table with columns and policies' },
  { name: 'mb_describe_table', desc: 'Table columns and types' },
  { name: 'mb_alter_table', desc: 'Add or remove a column' },
  { name: 'mb_drop_table', desc: 'Drop a table and its rows' },
  { name: 'mb_sql', desc: 'Run SQL: joins, aggregation, DDL' },
  { name: 'mb_sql_preview', desc: 'Check the impact of a statement before running it' },
  { name: 'mb_generate_types', desc: 'Generate TypeScript types' },
  { name: 'mb_query_rows', desc: 'Read rows with filter, order and limit' },
  { name: 'mb_insert_rows', desc: 'Insert one or many rows' },
  { name: 'mb_upsert_rows', desc: 'Insert or merge on a key' },
  { name: 'mb_update_row', desc: 'Update a row' },
  { name: 'mb_update_where', desc: 'Update every matching row' },
  { name: 'mb_delete_row', desc: 'Delete a row' },
  { name: 'mb_delete_where', desc: 'Delete by filter and return what was deleted' },
  { name: 'mb_count_rows', desc: 'Count or aggregate rows' },
  { name: 'mb_aggregate', desc: 'sum/avg/min/max/count' },
  { name: 'mb_search', desc: 'Text search across columns' },
  { name: 'mb_create_bucket', desc: 'Create a storage bucket' },
  { name: 'mb_list_buckets', desc: 'Buckets and their sizes' },
  { name: 'mb_delete_bucket', desc: 'Delete a bucket and its objects' },
  { name: 'mb_put_object', desc: 'Upload an object (text or base64)' },
  { name: 'mb_get_object', desc: 'Read an object' },
  { name: 'mb_head_object', desc: 'Object metadata without its content' },
  { name: 'mb_list_objects', desc: 'List by key prefix' },
  { name: 'mb_copy_object', desc: 'Copy an object' },
  { name: 'mb_delete_object', desc: 'Delete objects' },
  { name: 'mb_presign', desc: 'Signed URL that expires after a delay' },
  { name: 'mb_storage_stat', desc: 'Total storage' },
  { name: 'mb_snapshot', desc: 'Row snapshot with a cursor' },
  { name: 'mb_watch', desc: 'Wait for a realtime change' },
  { name: 'mb_changes', desc: 'Stream changes immediately' },
  { name: 'mb_upload_file', desc: 'Upload a file (base64)' },
  { name: 'mb_list_files', desc: 'Stored files' },
  { name: 'mb_create_user', desc: 'End user (email/password)' },
  { name: 'mb_list_users', desc: 'Project users' },
  { name: 'mb_publish_site', desc: 'Publish an HTML page as a site' },
  { name: 'mb_list_sites', desc: 'Published pages' },
  { name: 'mb_bootstrap', desc: 'Build a whole app in one call' },
  { name: 'mb_send_email', desc: 'Send email from the owner account' },
  { name: 'mb_create_event', desc: 'Calendar event with invites' },
  { name: 'mb_create_doc', desc: 'New Google Doc' },
  { name: 'mb_sheet_append', desc: 'Append rows to a Google Sheet' },
  { name: 'mb_sheet_read', desc: 'Read a Google Sheet' },
  { name: 'mb_export_project', desc: 'JSON backup' },
  { name: 'mb_import_project', desc: 'Restore a backup' },
  { name: 'mb_api_reference', desc: 'Full API reference' },
  { name: 'mb_guide', desc: 'Short guides: sql/storage/realtime/rls' }
];

function agentManifest_(proj) {
  var base = ScriptApp.getService().getUrl();
  var env = {
    GASBASE_URL: base,
    GASBASE_PROJECT: proj.id,
    GASBASE_KEY: proj.serviceKey
  };
  return {
    endpoint: base,
    project: proj.id,
    keys: { anon: proj.anonKey, service: proj.serviceKey },
    tools: MCP_TOOLS,
    mcp: {
      gasbase: {
        command: 'node',
        args: ['/absolute/path/to/gasbase-mcp/index.js'],
        env: env
      }
    },
    mcpNpx: {
      gasbase: { command: 'npx', args: ['-y', 'gasbase-mcp'], env: env }
    },
    prompt:
      'You are building a complete app on gasBase (database + storage + auth + hosting on Google Drive).\n' +
      'Project: ' + proj.id + '\nEndpoint: ' + base + '\n\n' +
      'Plan: (1) design tables and columns, (2) create them with mb_create_table, (3) insert seed data, ' +
      '(4) build the UI and upload it with mb_publish_site, (5) wire the UI to the API with the anon key. ' +
      'Use the service key only in agent tools, and never ship it in client code.'
  };
}

/**
 * Live self-test (not exposed through the web router). Run from the editor
 * or via the Apps Script API with the owner's token.
 */
function selfTest() {
  var out = { steps: [] };
  var proj = projectCreate_('selftest-' + Date.now());
  out.project = proj.id; out.steps.push('project');
  tableCreate_(proj.id, 'items', [{ name: 'title', type: 'text' }, { name: 'n', type: 'number' }], { read: 'public', write: 'service' });
  out.steps.push('table');
  rowsInsert_(proj.id, 'items', [{ title: 'a', n: 1 }, { title: 'b', n: 2 }], 'self');
  var q = rowsQuery_(proj.id, 'items', { limit: 10 });
  out.rows = q.total; out.steps.push('insert+query');
  rowsUpdate_(proj.id, 'items', { id: q.rows[0].id }, { n: 9 });
  out.steps.push('update');
  var site = sitePut_(proj, 'default', 'index.html', '<h1>self test</h1>');
  out.site = site.url; out.steps.push('publish');
  var dump = projectExport_(proj);
  out.exported = Object.keys(dump.tables); out.steps.push('export');
  var imp = projectImport_(proj, dump);
  out.importAdded = imp.imported.reduce(function (a, b) { return a + b.added; }, 0); out.steps.push('import');
  out.tools = agentManifest_(proj).tools.length; out.steps.push('manifest');
  projectDelete_(proj.id);
  out.cleaned = true; out.steps.push('cleanup');
  return out;
}
