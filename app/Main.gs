
function authzProbe_() {
  try {
    var r = UrlFetchApp.fetch('https://api.github.com/zen', { muteHttpExceptions: true });
    return 'OK ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 40);
  } catch (e) {
    return 'FAIL ' + String((e && e.message) || e).slice(0, 120);
  }
}
