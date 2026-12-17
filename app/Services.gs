/**
 * Google services exposed per project: Gmail, Calendar, Docs, Sheets.
 */

function svcSendEmail_(pid, p) {
  if (!p.to) throw new Error('Missing "to"');
  if (!p.subject) throw new Error('Missing "subject"');
  var opts = { to: p.to, subject: p.subject, body: p.body || '', htmlBody: p.html || undefined };
  if (p.cc) opts.cc = p.cc;
  if (p.bcc) opts.bcc = p.bcc;
  MailApp.sendEmail(opts);
  return { sent: true, to: p.to, quotaRemaining: MailApp.getRemainingDailyQuota() };
}

function svcCreateEvent_(pid, p) {
  if (!p.title) throw new Error('Missing "title"');
  if (!p.start) throw new Error('Missing "start"');
  var start = new Date(p.start);
  var end = p.end ? new Date(p.end) : new Date(start.getTime() + 3600000);
  var event = CalendarApp.getDefaultCalendar().createEvent(p.title, start, end, {
    description: p.description || '', location: p.location || ''
  });
  if (p.guests) String(p.guests).split(',').forEach(function (g) { if (g.trim()) event.addGuest(g.trim()); });
  return { id: event.getId(), title: event.getTitle(), start: start.toISOString(), end: end.toISOString() };
}

function svcCreateDoc_(pid, p) {
  var title = p.title || 'Document';
  var doc = DocumentApp.create(title);
  if (p.content) {
    var body = doc.getBody();
    String(p.content).split('\n').forEach(function (line) { body.appendParagraph(line); });
  }
  doc.saveAndClose();
  var file = DriveApp.getFileById(doc.getId());
  file.moveTo(projectFolder_(pid));
  if (p.public) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { id: doc.getId(), url: doc.getUrl(), title: title };
}

function svcSheet_(pid, title) {
  var name = (title || 'sheet') + '.sheet';
  var folder = projectFolder_(pid);
  var hit = fileIn_(folder, name, null);
  if (hit) return SpreadsheetApp.openById(hit.getId());
  var ss = SpreadsheetApp.create(title || 'sheet');
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  DriveApp.getFileById(ss.getId()).setName(name);
  return SpreadsheetApp.openById(ss.getId());
}

function svcSheetAppend_(pid, p) {
  if (!p.rows) throw new Error('Missing "rows"');
  var ss = svcSheet_(pid, p.title);
  var sheet = ss.getSheets()[0];
  var rows = Array.isArray(p.rows) ? p.rows : [p.rows];
  rows.forEach(function (r) {
    sheet.appendRow(Array.isArray(r) ? r : Object.keys(r).map(function (k) { return r[k]; }));
  });
  return { spreadsheetId: ss.getId(), url: ss.getUrl(), appended: rows.length };
}

function svcSheetRead_(pid, p) {
  var ss = svcSheet_(pid, p.title);
  var sheet = ss.getSheets()[0];
  var lastRow = Math.max(sheet.getLastRow(), 1);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var range = p.range || ('A1:' + colName_(lastCol) + lastRow);
  return { spreadsheetId: ss.getId(), url: ss.getUrl(), range: range, values: sheet.getRange(range).getValues() };
}

function colName_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
