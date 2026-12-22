/**
 * Remote Config — the Firebase product for changing values without shipping a
 * build. Stored beside the tables so a project's config travels with its data.
 *
 *   read  (remoteConfig)     any caller: an app needs its config before login
 *   write (remoteConfigSet)  developer or service key only
 */

function remoteConfigDoc_(pid) {
  return readJson_(dbFolder_(pid), '_remote_config.json', { values: {}, defaults: {}, version: 0 });
}

/* defaults first, then the live values on top: what a client gets is exactly
   what a developer would see in the console. */
function remoteConfigGet_(pid) {
  requireProject_(pid);
  var doc = remoteConfigDoc_(pid);
  var out = {}, k;
  for (k in doc.defaults) out[k] = doc.defaults[k];
  for (k in doc.values) out[k] = doc.values[k];
  return { values: out, version: doc.version || 0, updatedAt: doc.updatedAt || null };
}

function remoteConfigSet_(pid, p, ctx) {
  need_(ctx, ROLES_DEV_SERVICE);
  var doc = remoteConfigDoc_(pid);
  var incoming = p.values || p.params || {};
  if (p.defaults === true) {
    doc.defaults = merge_(doc.defaults || {}, incoming);
  } else {
    doc.values = merge_(doc.values || {}, incoming);
  }
  /* removing is its own list, because a value of null would be a real value */
  [].concat(p.remove || []).forEach(function (k) { delete doc.values[k]; });
  doc.version = (doc.version || 0) + 1;
  doc.updatedAt = new Date().toISOString();
  writeJson_(dbFolder_(pid), '_remote_config.json', doc);
  return { version: doc.version, values: Object.keys(doc.values).length,
           defaults: Object.keys(doc.defaults || {}).length };
}
