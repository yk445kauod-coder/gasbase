/**
 * S3-like object storage on top of Drive.
 *
 * Buckets are folders under p_<id>/objects/<bucket>; every bucket keeps a JSON
 * index (key -> fileId, size, etag, content-type, metadata) so LIST/HEAD are
 * cheap and do not page through the Drive API. Keys may contain slashes.
 *
 * Object bytes are served by the edge worker: it calls s3Get and streams the
 * decoded bytes back with the stored content type and ETag.
 */

var S3_MAX_OBJECT = 20 * 1024 * 1024;
var S3_BUCKET_RX = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;

/**
 * Bucket names are Drive folder names, so they have to be safe on both sides:
 * lowercase, no spaces, no path separators, 3-63 characters. Everything that
 * touches a bucket goes through here, which is why its absence broke every
 * object call with "s3BucketCheck_ is not defined".
 */
function s3BucketCheck_(name) {
  var b = String(name === undefined || name === null ? '' : name).trim().toLowerCase();
  if (!b) throw new Error('Missing "bucket"');
  if (b.length < 3) throw new Error('Bucket name is too short (min 3 chars)');
  if (b.length > 63) throw new Error('Bucket name is too long (max 63 chars)');
  if (!S3_BUCKET_RX.test(b)) {
    throw new Error('Bucket name must start and end with a letter or digit and contain only a-z, 0-9, dot, dash or underscore');
  }
  return b;
}

function objectsDir_(pid) { return sub_(projectFolder_(pid), 'objects'); }
function bucketDir_(pid, bucket) { return sub_(objectsDir_(pid), bucket); }

function s3IndexRead_(pid, bucket) {
  return readJson_(bucketDir_(pid, bucket), '_index.json', { keys: {}, updated: null });
}

function s3IndexWrite_(pid, bucket, index) {
  index.updated = now_();
  writeJson_(bucketDir_(pid, bucket), '_index.json', index);
  return index;
}

function s3BucketCreate_(pid, name, opts) {
  var b = s3BucketCheck_(name);
  var dir = bucketDir_(pid, b);
  var index = s3IndexRead_(pid, b);
  var existing = fileIn_(dir, '_index.json', null);
  if (!existing && !index.keys) s3IndexWrite_(pid, b, { keys: {} });
  var meta = readJson_(dir, '_bucket.json', null);
  if (!meta) {
    meta = { name: b, created: now_(), public: !!(opts && opts.public) };
    writeJson_(dir, '_bucket.json', meta);
  } else if (opts && opts.public !== undefined) {
    meta.public = !!opts.public;
    writeJson_(dir, '_bucket.json', meta);
  }
  return s3BucketInfo_(pid, b);
}

function s3BucketInfo_(pid, b) {
  var dir = bucketDir_(pid, b);
  var meta = readJson_(dir, '_bucket.json', { name: b, public: false });
  var index = s3IndexRead_(pid, b);
  var keys = Object.keys(index.keys || {});
  var bytes = keys.reduce(function (n, k) { return n + Number(index.keys[k].size || 0); }, 0);
  return { name: b, public: !!meta.public, created: meta.created || null, objects: keys.length, bytes: bytes, updated: index.updated || null };
}

function s3Buckets_(pid) {
  var dir = objectsDir_(pid);
  var it = dir.getFolders();
  var out = [];
  while (it.hasNext()) {
    var f = it.next();
    try { out.push(s3BucketInfo_(pid, f.getName())); } catch (e) { /* skip a folder we cannot read */ }
  }
  out.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  return { buckets: out, count: out.length };
}

function s3BucketDelete_(pid, name) {
  var b = s3BucketCheck_(name);
  var index = s3IndexRead_(pid, b);
  var keys = Object.keys(index.keys || {});
  keys.forEach(function (k) {
    try { DRV.getFileById(index.keys[k].id).setTrashed(true); } catch (e) { /* already gone */ }
  });
  var dir = bucketDir_(pid, b);
  try { dir.setTrashed(true); } catch (e) { /* ignore */ }
  return { deleted: b, objects: keys.length };
}

function s3KeyOf_(p) { return s3KeyClean_(p.objectKey || p.key); }

function s3KeyClean_(key) {
  var k = String(key || '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!k) throw new Error('Missing "key"');
  if (k.length > 900) throw new Error('Key is too long (max 900 chars)');
  if (k.indexOf('..') >= 0) throw new Error('Key may not contain ".."');
  return k;
}

function s3Etag_(bytes) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes);
  return digest.map(function (b) {
    var v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function s3Put_(pid, p) {
  var b = s3BucketCheck_(p.bucket);
  var key = s3KeyOf_(p);
  var bytes = p.dataBase64 ? Utilities.base64Decode(p.dataBase64) : Utilities.newBlob(String(p.text || '')).getBytes();
  if (!bytes.length) throw new Error('Empty object');
  if (bytes.length > S3_MAX_OBJECT) throw new Error('Object too large (' + bytes.length + ' bytes, max ' + S3_MAX_OBJECT + ')');
  var contentType = p.contentType || 'application/octet-stream';
  var index = s3IndexRead_(pid, b);
  var prev = index.keys[key];

  var lock = lockAcquire_(30000);
  try {
    if (prev) { try { DRV.getFileById(prev.id).setTrashed(true); } catch (e) { /* replaced */ } }
    var blob = Utilities.newBlob(bytes, contentType, s3FileName_(key));
    var file = s3FolderFor_(pid, b, key).createFile(blob);
    var etag = s3Etag_(bytes);
    index.keys[key] = {
      id: file.getId(), size: bytes.length, etag: etag, contentType: contentType,
      updated: now_(), meta: p.meta || null, cacheControl: p.cacheControl || 'public, max-age=3600'
    };
    s3IndexWrite_(pid, b, index);
    return { bucket: b, key: key, etag: etag, size: bytes.length, contentType: contentType, updated: index.keys[key].updated };
  } finally { lockRelease_(lock); }
}

function s3FileName_(key) {
  var parts = key.split('/');
  var last = parts[parts.length - 1] || 'object';
  return last.slice(0, 200);
}

function s3FolderFor_(pid, bucket, key) {
  var parts = key.split('/');
  parts.pop();
  var dir = bucketDir_(pid, bucket);
  parts.forEach(function (part) { if (part) dir = sub_(dir, part); });
  return dir;
}

function s3Entry_(pid, p) {
  var b = s3BucketCheck_(p.bucket);
  var key = s3KeyOf_(p);
  var index = s3IndexRead_(pid, b);
  var hit = index.keys[key];
  if (!hit) throw new Error('NoSuchKey: ' + b + '/' + key);
  return { bucket: b, key: key, entry: hit };
}

function s3Head_(pid, p) {
  var r = s3Entry_(pid, p);
  return {
    bucket: r.bucket, key: r.key, size: r.entry.size, etag: r.entry.etag,
    contentType: r.entry.contentType, updated: r.entry.updated, meta: r.entry.meta || null
  };
}

function s3Get_(pid, p) {
  var r = s3Entry_(pid, p);
  if (r.entry.size > MAX_DOWNLOAD) {
    throw new Error('Object is ' + r.entry.size + ' bytes; max inline download is ' + MAX_DOWNLOAD + '. Use a signed URL to stream it.');
  }
  var file = DRV.getFileById(r.entry.id);
  return {
    bucket: r.bucket, key: r.key, size: r.entry.size, etag: r.entry.etag,
    contentType: r.entry.contentType, updated: r.entry.updated,
    cacheControl: r.entry.cacheControl || 'public, max-age=3600',
    dataBase64: Utilities.base64Encode(file.getBlob().getBytes())
  };
}

function s3List_(pid, p) {
  var b = s3BucketCheck_(p.bucket);
  var index = s3IndexRead_(pid, b);
  var prefix = String(p.prefix || '');
  var delimiter = String(p.delimiter || '');
  var limit = Math.min(Number(p.limit || 1000), 1000);
  var keys = Object.keys(index.keys).sort();
  var out = [], prefixes = {}, count = 0;
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (prefix && k.indexOf(prefix) !== 0) continue;
    if (delimiter) {
      var rest = k.slice(prefix.length);
      var at = rest.indexOf(delimiter);
      if (at >= 0) { prefixes[prefix + rest.slice(0, at + 1)] = 1; continue; }
    }
    if (count++ >= limit) break;
    var e = index.keys[k];
    out.push({ key: k, size: e.size, etag: e.etag, contentType: e.contentType, updated: e.updated });
  }
  return {
    bucket: b, prefix: prefix, delimiter: delimiter,
    keys: out, prefixes: Object.keys(prefixes).sort(),
    truncated: count > limit, count: out.length
  };
}

function s3Delete_(pid, p) {
  var b = s3BucketCheck_(p.bucket);
  var keys = p.keys && p.keys.length ? p.keys : [p.objectKey || p.key];
  var index = s3IndexRead_(pid, b);
  var deleted = [];
  keys.forEach(function (raw) {
    var key = s3KeyClean_(raw);
    var hit = index.keys[key];
    if (!hit) return;
    try { DRV.getFileById(hit.id).setTrashed(true); } catch (e) { /* already gone */ }
    delete index.keys[key];
    deleted.push(key);
  });
  if (deleted.length) s3IndexWrite_(pid, b, index);
  return { bucket: b, deleted: deleted, count: deleted.length };
}

function s3Copy_(pid, p) {
  var from = { bucket: p.fromBucket || p.bucket, objectKey: p.fromKey || s3KeyOf_(p) };
  var to = { bucket: p.toBucket || p.bucket, objectKey: p.toKey || s3KeyOf_(p) };
  var src = s3Entry_(pid, from);
  var file = DRV.getFileById(src.entry.id);
  var bytes = file.getBlob().getBytes();
  return s3Put_(pid, {
    bucket: to.bucket, objectKey: s3KeyClean_(to.objectKey), dataBase64: Utilities.base64Encode(bytes),
    contentType: src.entry.contentType, meta: src.entry.meta, cacheControl: src.entry.cacheControl
  });
}

function s3Sign_(secret, payload) {
  var raw = Utilities.computeHmacSha256Signature(payload, secret);
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '');
}

/**
 * Creates a time limited URL for one object. The signature covers the project,
 * bucket, key, operation and expiry, so it cannot be replayed on another key.
 */
function s3Presign_(pid, p) {
  var proj = projectGet_(pid);
  var b = s3BucketCheck_(p.bucket);
  var key = s3KeyOf_(p);
  var op = (p.op || 'get').toLowerCase();
  if (op !== 'get' && op !== 'put') throw new Error('op must be "get" or "put"');
  var ttl = Math.min(Math.max(Number(p.ttl || 900), 30), 604800);
  var exp = Math.floor(Date.now() / 1000) + ttl;
  var payload = [pid, b, key, op, exp].join('\n');
  var sig = s3Sign_(proj.serviceKey, payload);
  var base = (p.baseUrl || cfCfg_().host || 'https://gasbase.pages.dev').replace(/\/+$/, '');
  var path = '/s3/' + encodeURIComponent(pid) + '/' + encodeURIComponent(b) + '/' + key.split('/').map(encodeURIComponent).join('/');
  return {
    url: (base ? base : '') + path + '?exp=' + exp + '&sig=' + sig + '&op=' + op,
    method: op.toUpperCase(), bucket: b, key: key, expires: exp, ttl: ttl
  };
}

function s3Verify_(pid, p) {
  var proj = projectGet_(pid);
  var b = s3BucketCheck_(p.bucket);
  var key = s3KeyOf_(p);
  var op = String(p.op || 'get').toLowerCase();
  var exp = Number(p.exp || 0);
  if (!exp || exp * 1000 < Date.now()) throw new Error('Signature expired');
  var expected = s3Sign_(proj.serviceKey, [pid, b, key, op, exp].join('\n'));
  if (expected !== String(p.sig || '')) throw new Error('Signature mismatch');
  return { valid: true, op: op, expires: exp };
}

function s3Stat_(pid) {
  var all = s3Buckets_(pid);
  return {
    buckets: all.count,
    objects: all.buckets.reduce(function (n, b) { return n + b.objects; }, 0),
    bytes: all.buckets.reduce(function (n, b) { return n + b.bytes; }, 0)
  };
}
