/**
 * Per-project file storage inside Drive. Files live in p_<id>/files.
 */

var MAX_UPLOAD = 25 * 1024 * 1024;
var MAX_DOWNLOAD = 8 * 1024 * 1024;

function filesDir_(pid, folder) {
  var dir = sub_(projectFolder_(pid), 'files');
  if (!folder) return dir;
  String(folder).split('/').forEach(function (part) {
    var name = part.trim();
    if (name) dir = sub_(dir, name);
  });
  return dir;
}

function fileUpload_(pid, p) {
  if (!p.name) throw new Error('Missing "name"');
  if (!p.dataBase64) throw new Error('Missing "dataBase64"');
  var bytes = Utilities.base64Decode(p.dataBase64);
  if (bytes.length > MAX_UPLOAD) throw new Error('File too large (max 25MB)');
  var blob = Utilities.newBlob(bytes, p.mimeType || 'application/octet-stream', p.name);
  var file = filesDir_(pid, p.folder).createFile(blob);
  if (p.public) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return fileInfo_(file);
}

function fileList_(pid, folder) {
  var dir = filesDir_(pid, folder);
  var out = [];
  var it = dir.getFiles();
  while (it.hasNext()) out.push(fileInfo_(it.next()));
  out.sort(function (a, b) { return a.updated < b.updated ? 1 : -1; });
  var subs = dir.getFolders();
  var folders = [];
  while (subs.hasNext()) { var s = subs.next(); folders.push({ name: s.getName(), id: s.getId() }); }
  return { folder: folder || '', files: out, folders: folders };
}

function fileGet_(pid, id) {
  var file = DriveApp.getFileById(id);
  if (file.getSize() > MAX_DOWNLOAD) {
    throw new Error('File is ' + file.getSize() + ' bytes; open it directly in Drive: ' + file.getUrl());
  }
  return {
    id: id, name: file.getName(), mimeType: file.getMimeType(), size: file.getSize(),
    dataBase64: Utilities.base64Encode(file.getBlob().getBytes()), url: file.getUrl()
  };
}

function fileDelete_(pid, id) {
  DriveApp.getFileById(id).setTrashed(true);
  return { deleted: id };
}

function fileShare_(pid, id, p) {
  var file = DriveApp.getFileById(id);
  if (p.anyone) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  else if (p.email) {
    file.addViewer(p.email);
    if (p.role === 'writer') file.addEditor(p.email);
  } else throw new Error('Provide "email" or "anyone": true');
  return { id: id, url: file.getUrl(), downloadUrl: file.getDownloadUrl() };
}

function fileInfo_(file) {
  return {
    id: file.getId(), name: file.getName(), mimeType: file.getMimeType(), size: file.getSize(),
    updated: file.getLastUpdated().toISOString(), url: file.getUrl(), downloadUrl: file.getDownloadUrl()
  };
}
