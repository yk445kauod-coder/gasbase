/**
 * Drive adapter with two back ends.
 *
 * Drive REST works under `drive.file`, which keeps a third-party install
 * verification-free — but every call is a UrlFetchApp call, and a consumer
 * account gets 20,000 of those a day. On the owner's own deployment that is a
 * self-inflicted ceiling: DriveApp is a native service and costs nothing from
 * that quota.
 *
 * So the native service is preferred whenever the scope allows it, and REST is
 * the fallback for installs that cannot hold `auth/drive`. Both expose the same
 * surface — DriveApp's own API already has this shape — so call sites never
 * learn which one they are talking to.
 */
/**
 * How many UrlFetchApp calls this script has made today.
 *
 * The REST back end spends one of Google's 20,000 daily urlfetch calls on every
 * storage operation, and nothing in the product ever told you how close you
 * were. CacheService is not atomic, so this is a gauge and not an accounting
 * ledger — but a gauge is what you need to notice a runaway loop before the
 * platform stops answering.
 */
function urlfetchKey_() {
  return 'gb:uf:' + Utilities.formatDate(new Date(), 'GMT', 'yyyyMMdd');
}

function noteUrlFetch_() {
  try {
    var cache = CacheService.getScriptCache();
    var n = Number(cache.get(urlfetchKey_()) || 0) + 1;
    cache.put(urlfetchKey_(), String(n), 21600);
  } catch (e) {}
}

function urlfetchCalls_() {
  try { return Number(CacheService.getScriptCache().get(urlfetchKey_()) || 0); }
  catch (e) { return null; }
}

var DRV = (function () {
  var API = 'https://www.googleapis.com/drive/v3';
  var UP = 'https://www.googleapis.com/upload/drive/v3';
  var FOLDER = 'application/vnd.google-apps.folder';
  var FIELDS = 'id,name,mimeType,size,modifiedTime,trashed,webViewLink,parents';

  function token() { return ScriptApp.getOAuthToken(); }

  function call(method, url, body, raw, contentType) {
    var params = { method: method, headers: { Authorization: 'Bearer ' + token() }, muteHttpExceptions: true };
    if (raw) { params.payload = body; params.contentType = contentType; }
    else if (body !== undefined && body !== null) {
      params.payload = JSON.stringify(body);
      params.contentType = 'application/json';
    }
    noteUrlFetch_();
    var res = UrlFetchApp.fetch(url, params);
    var code = res.getResponseCode();
    if (code >= 400) {
      var msg = res.getContentText();
      try { msg = JSON.parse(msg).error.message; } catch (e) {}
      throw new Error('Drive API ' + code + ': ' + msg);
    }
    var txt = res.getContentText();
    return txt ? JSON.parse(txt) : {};
  }

  function meta(id) {
    return call('get', API + '/files/' + encodeURIComponent(id) + '?fields=' + FIELDS);
  }

  function list(q) {
    var out = [], pageToken = null;
    do {
      var url = API + '/files?fields=nextPageToken,files(' + FIELDS + ')&pageSize=1000' +
        (q ? '&q=' + encodeURIComponent(q) : '') +
        (pageToken ? '&pageToken=' + pageToken : '');
      var res = call('get', url);
      out = out.concat(res.files || []);
      pageToken = res.nextPageToken;
    } while (pageToken);
    return out;
  }

  function iterator(items, wrap) {
    var i = 0;
    return {
      hasNext: function () { return i < items.length; },
      next: function () {
        if (i >= items.length) throw new Error('No more items');
        return wrap(items[i++]);
      }
    };
  }

  function upload(m, bytes, mime) {
    var boundary = 'gb' + Utilities.getUuid().replace(/-/g, '');
    var head = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(m) + '\r\n--' + boundary + '\r\nContent-Type: ' + mime + '\r\n\r\n';
    var payload = Utilities.newBlob(head).getBytes()
      .concat(bytes)
      .concat(Utilities.newBlob('\r\n--' + boundary + '--').getBytes());
    return call('post', UP + '/files?uploadType=multipart&fields=' + FIELDS, payload, true,
      'multipart/related; boundary=' + boundary);
  }

  function folderObj(m) {
    return {
      getId: function () { return m.id; },
      getName: function () { return m.name; },
      isTrashed: function () { return !!m.trashed; },
      setTrashed: function (v) { call('patch', API + '/files/' + m.id, { trashed: !!v }); m.trashed = !!v; },
      createFolder: function (name) {
        return folderObj(call('post', API + '/files?fields=' + FIELDS,
          { name: name, mimeType: FOLDER, parents: [m.id] }));
      },
      createFile: function (a, b, c) {
        var isBlob = a && typeof a === 'object' && typeof a.getBytes === 'function';
        /* createFile(name, content, mimeType) — newBlob takes (data, type, name) */
        var blob = isBlob ? a
          : Utilities.newBlob(String(b === undefined ? '' : b), c || 'text/plain', String(a || 'file'));
        var made = upload({ name: blob.getName() || 'file', parents: [m.id] }, blob.getBytes(),
          blob.getContentType() || 'application/octet-stream');
        return fileObj(made);
      },
      getFiles: function () {
        return iterator(list("'" + m.id + "' in parents and mimeType != '" + FOLDER + "' and trashed = false"), fileObj);
      },
      getFolders: function () {
        return iterator(list("'" + m.id + "' in parents and mimeType = '" + FOLDER + "' and trashed = false"), folderObj);
      },
      getFoldersByName: function (name) {
        return iterator(list("name = '" + String(name).replace(/'/g, "\\'") + "' and mimeType = '" + FOLDER +
          "' and '" + m.id + "' in parents and trashed = false"), folderObj);
      },
      getFilesByName: function (name) {
        return iterator(list("name = '" + String(name).replace(/'/g, "\\'") + "' and mimeType != '" + FOLDER +
          "' and '" + m.id + "' in parents and trashed = false"), fileObj);
      }
    };
  }

  function fileObj(m) {
    return {
      getId: function () { return m.id; },
      getName: function () { return m.name; },
      isTrashed: function () { return !!m.trashed; },
      getMimeType: function () { return m.mimeType; },
      getSize: function () { return Number(m.size || 0); },
      getLastUpdated: function () { return new Date(m.modifiedTime || Date.now()); },
      getUrl: function () { return m.webViewLink || ('https://drive.google.com/file/d/' + m.id + '/view'); },
      getDownloadUrl: function () { return 'https://drive.google.com/uc?id=' + m.id + '&export=download'; },
      getBlob: function () {
        noteUrlFetch_();
        var res = UrlFetchApp.fetch(API + '/files/' + m.id + '?alt=media',
          { headers: { Authorization: 'Bearer ' + token() }, muteHttpExceptions: true });
        if (res.getResponseCode() >= 400) {
          throw new Error('Drive download failed (' + res.getResponseCode() + ') for ' + m.name);
        }
        return res.getBlob().setName(m.name || 'file');
      },
      setContent: function (txt) {
        var mime = m.mimeType || 'text/plain';
        var made = call('patch', UP + '/files/' + m.id + '?uploadType=media&fields=' + FIELDS,
          Utilities.newBlob(String(txt)).getBytes(), true, mime);
        m.size = made.size; m.modifiedTime = made.modifiedTime;
      },
      setTrashed: function (v) { call('patch', API + '/files/' + m.id, { trashed: !!v }); m.trashed = !!v; },
      setName: function (n) { var made = call('patch', API + '/files/' + m.id + '?fields=' + FIELDS, { name: n }); m.name = made.name; },
      moveTo: function (folder) {
        var from = (m.parents || []).join(',');
        call('patch', API + '/files/' + m.id + '?addParents=' + folder.getId() +
          (from ? '&removeParents=' + from : '') + '&fields=' + FIELDS);
        m.parents = [folder.getId()];
      },
      setSharing: function (access, perm) {
        call('post', API + '/files/' + m.id + '/permissions', { role: perm, type: access });
      },
      addViewer: function (email) {
        call('post', API + '/files/' + m.id + '/permissions', { role: 'reader', type: 'user', emailAddress: email });
      },
      addEditor: function (email) {
        call('post', API + '/files/' + m.id + '/permissions', { role: 'writer', type: 'user', emailAddress: email });
      }
    };
  }

  var rest = {
    mode: 'rest',
    /* Rebuild a folder handle from an id alone, with no network round trip.
       Callers that already hold a verified id use this to stop spending a
       UrlFetchApp call per request just to re-check the folder exists. */
    fromMeta: function (m) { return folderObj(m); },
    Access: { ANYONE: 'anyone', ANYONE_WITH_LINK: 'anyone', DOMAIN_WITH_LINK: 'domain' },
    Permission: { VIEW: 'reader', EDIT: 'writer', COMMENT: 'commenter' },
    getFolderById: function (id) { return folderObj(meta(id)); },
    getFileById: function (id) { return fileObj(meta(id)); },
    createFolder: function (name) {
      return folderObj(call('post', API + '/files?fields=' + FIELDS, { name: name, mimeType: FOLDER }));
    },
    getFoldersByName: function (name) {
      return iterator(list("name = '" + String(name).replace(/'/g, "\\'") + "' and mimeType = '" + FOLDER +
        "' and trashed = false"), folderObj);
    }
  };

  /* DriveApp's objects already answer every method the call sites use, so the
     native back end is a passthrough. Everything that touches DriveApp lives
     inside the probe: outside Apps Script the symbol does not exist at all, and
     building the object eagerly would throw before the fallback is reached. */
  try {
    DriveApp.getRootFolder();
    return {
      mode: 'native',
      fromMeta: function (m) { return DriveApp.getFolderById(m.id); },
      Access: {
        ANYONE: DriveApp.Access.ANYONE,
        ANYONE_WITH_LINK: DriveApp.Access.ANYONE_WITH_LINK,
        DOMAIN_WITH_LINK: DriveApp.Access.DOMAIN_WITH_LINK
      },
      Permission: {
        VIEW: DriveApp.Permission.VIEW,
        EDIT: DriveApp.Permission.EDIT,
        COMMENT: DriveApp.Permission.COMMENT
      },
      getFolderById: function (id) { return DriveApp.getFolderById(id); },
      getFileById: function (id) { return DriveApp.getFileById(id); },
      createFolder: function (name) { return DriveApp.createFolder(name); },
      getFoldersByName: function (name) { return DriveApp.getFoldersByName(name); }
    };
  } catch (e) {
    /* no auth/drive scope, or no DriveApp at all: REST under drive.file */
    return rest;
  }
})();
