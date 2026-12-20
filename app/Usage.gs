/**
 * Usage, analytics and error logs — the parts of Firebase that are cheap to
 * keep inside the project folder.
 */

function projectUsage_(pid) {
  var tables = [], rows = 0, rowBytes = 0;
  try { tables = tablesAll_(pid) || []; } catch (e) { tables = []; }
  tables.forEach(function (t) {
    try {
      var list = tableRows_(pid, t.name) || [];
      rows += list.length;
      for (var i = 0; i < list.length; i++) rowBytes += JSON.stringify(list[i]).length;
    } catch (e) { /* a broken table must not break the summary */ }
  });
  var files = [], site = [];
  try { files = (fileList_(pid) || {}).files || []; } catch (e) {}
  try { site = siteFiles_(pid, 'default') || []; } catch (e) {}
  var fileBytes = 0, siteBytes = 0;
  files.forEach(function (f) { fileBytes += Number(f.size || 0); });
  site.forEach(function (f) { siteBytes += Number(f.size || 0); });
  return {
    tables: tables.length, rows: rows, rowBytes: rowBytes,
    files: files.length, fileBytes: fileBytes,
    siteFiles: site.length, siteBytes: siteBytes,
    bytes: rowBytes + fileBytes + siteBytes
  };
}

/* Takes the developer id; the full usage breakdown for the profile page. */
function devUsageStats_(devId) {
  var total = { projects: 0, tables: 0, rows: 0, files: 0, bytes: 0 };
  var list = (projectsAll_() || []).filter(function (p) { return p.owner === devId; });
  total.projects = list.length;
  list.forEach(function (p) {
    try {
      var u = projectUsage_(p.id);
      total.tables += u.tables; total.rows += u.rows;
      total.files += u.files + u.siteFiles; total.bytes += u.bytes;
    } catch (e) { /* skip */ }
  });
  return total;
}

/* ---------------- analytics ---------------- */

function analyticsFile_(pid) {
  return readJson_(projectFolder_(pid), '_analytics.json', { total: 0, days: {} });
}

function analyticsPush_(pid, name, n) {
  var a = analyticsFile_(pid);
  var day = now_().slice(0, 10);
  var add = Math.max(1, Number(n) || 1);
  a.days[day] = (a.days[day] || 0) + add;
  a.total = (a.total || 0) + add;
  var keys = Object.keys(a.days).sort();
  while (keys.length > 90) delete a.days[keys.shift()];
  writeJson_(projectFolder_(pid), '_analytics.json', a);
  return { day: day, count: a.days[day], total: a.total };
}

function analyticsSummary_(pid) {
  var a = analyticsFile_(pid);
  var days = a.days || {};
  var keys = Object.keys(days).sort().slice(-14);
  var series = keys.map(function (k) { return { day: k, count: days[k] }; });
  return { total: a.total || 0, days: days, series: series };
}

/* ---------------- error log ---------------- */

function logsFile_(pid) {
  return readJson_(projectFolder_(pid), '_logs.json', { list: [] });
}

function logPush_(pid, level, message, meta) {
  var l = logsFile_(pid);
  l.list.unshift({
    at: now_(), level: String(level || 'error').slice(0, 12),
    message: String(message || '').slice(0, 600), meta: meta || null
  });
  l.list = l.list.slice(0, 100);
  writeJson_(projectFolder_(pid), '_logs.json', l);
  return { ok: true, kept: l.list.length };
}

function logsList_(pid) { return logsFile_(pid).list; }

function logsClear_(pid) {
  writeJson_(projectFolder_(pid), '_logs.json', { list: [] });
  return { cleared: true };
}
