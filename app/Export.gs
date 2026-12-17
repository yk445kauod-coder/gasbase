/**
 * Whole-project backup: export to JSON, import back idempotently.
 */

function projectExport_(proj) {
  var schema = schemaGet_(proj.id);
  var tables = {};
  Object.keys(schema.tables || {}).forEach(function (name) {
    tables[name] = {
      columns: schema.tables[name].columns || [],
      policy: schema.tables[name].policy || {},
      rows: tableRows_(proj.id, name)
    };
  });
  var users = (usersBox_(proj.id).users || []).map(function (u) {
    return { id: u.id, email: u.email, createdAt: u.createdAt, lastLogin: u.lastLogin };
  });
  return {
    version: 1,
    exportedAt: now_(),
    project: { id: proj.id, name: proj.name },
    tables: tables,
    users: users,
    sites: siteList_(proj, 'default')
  };
}

function projectImport_(proj, dump) {
  if (!dump || !dump.tables) throw new Error('ملف نسخة احتياطية غير صالح');
  var report = [];
  var schema = schemaGet_(proj.id);
  Object.keys(dump.tables).forEach(function (name) {
    var t = dump.tables[name] || {};
    if (!schema.tables[name]) tableCreate_(proj.id, name, t.columns || [], t.policy || {});
    var existing = tableRows_(proj.id, name);
    var have = {};
    existing.forEach(function (r) { have[r.id] = 1; });
    var incoming = (t.rows || []).filter(function (r) { return r && r.id && !have[r.id]; });
    if (incoming.length) tableRowsSave_(proj.id, name, existing.concat(incoming));
    report.push({ table: name, added: incoming.length, skipped: (t.rows || []).length - incoming.length });
  });
  return { imported: report };
}
