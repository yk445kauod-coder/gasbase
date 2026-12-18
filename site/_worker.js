/**
 * gasBase edge: static assets, the JSON API bridge, S3-style object routes
 * and the real-time long-poll proxy.
 *
 * Everything that touches data goes to the Apps Script deployment, which holds
 * the keys and the policies. The worker only translates HTTP into
 * {action, payload, token} calls and turns base64 back into bytes.
 */

import { handleMcp } from './mcp.js';

/* the owner-run Apps Script deployment (executeAs USER_DEPLOYING): it is the
   only endpoint a server-to-server caller can reach without a Google session */
const GAS = 'https://script.google.com/macros/s/AKfycbxkcrmiOOwn2r2I3JDaXo1PurKGcfzDHb-Fk-puMqhs1PcuYhdkeu1U53hbw3WUdpiJ/exec';
const API = GAS;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, POST, HEAD, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-mb-key, if-none-match, x-mb-token',
  'access-control-max-age': '86400',
  'access-control-expose-headers': 'etag, content-length, content-type, x-mb-cursor',
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra },
  });
}

function fail(message, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function call(action, payload, token) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, payload, token }),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { ok: false, error: 'Upstream returned non-JSON', raw: text.slice(0, 400) }; }
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function handleS3(url, request) {
  const parts = url.pathname.split('/').filter(Boolean); // ['s3', project, bucket, ...key]
  if (parts.length < 3) return fail('Expected /s3/<project>/<bucket>/<key>');
  const project = decodeURIComponent(parts[1]);
  const bucket = decodeURIComponent(parts[2]);
  const key = parts.slice(3).map(decodeURIComponent).join('/');
  const apiKey = request.headers.get('x-mb-key') || url.searchParams.get('key') || '';
  const token = request.headers.get('x-mb-token') || url.searchParams.get('token') || null;
  const payload = {
    project, bucket, objectKey: key, apikey: apiKey,
    sig: url.searchParams.get('sig'), exp: url.searchParams.get('exp'), op: url.searchParams.get('op'),
  };

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (!key) {
    if (request.method === 'GET') {
      const r = await call('s3List', {
        ...payload,
        prefix: url.searchParams.get('prefix') || '',
        delimiter: url.searchParams.get('delimiter') || '',
        limit: url.searchParams.get('limit') || 1000,
      }, token);
      return r.ok ? json(r.data) : fail(r.error, 404);
    }
    if (request.method === 'PUT' || request.method === 'POST') {
      const r = await call('s3BucketCreate', { ...payload }, token);
      return r.ok ? json(r.data) : fail(r.error, 400);
    }
    if (request.method === 'DELETE') {
      const r = await call('s3BucketDelete', { ...payload }, token);
      return r.ok ? json(r.data) : fail(r.error, 400);
    }
    return fail('Method not allowed', 405);
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    const r = await call('s3Get', payload, token);
    if (!r.ok) return fail(r.error, /NoSuchKey/.test(r.error || '') ? 404 : 403);
    const d = r.data;
    const etag = '"' + d.etag + '"';
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag, ...CORS } });
    const headers = {
      'content-type': d.contentType || 'application/octet-stream',
      'content-length': String(d.size),
      etag,
      'cache-control': d.cacheControl || 'public, max-age=3600',
      'last-modified': d.updated || new Date().toUTCString(),
      'x-mb-key': d.key,
      ...CORS,
    };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(b64ToBytes(d.dataBase64), { status: 200, headers });
  }

  if (request.method === 'PUT' || request.method === 'POST') {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > 20 * 1024 * 1024) return fail('Object larger than 20MB', 413);
    const metaHeader = request.headers.get('x-mb-meta');
    let meta = null;
    if (metaHeader) { try { meta = JSON.parse(metaHeader); } catch { meta = null; } }
    const r = await call('s3Put', {
      ...payload,
      dataBase64: bytesToB64(buf),
      contentType: request.headers.get('content-type') || 'application/octet-stream',
      meta,
    }, token);
    return r.ok ? json(r.data, 200, { etag: '"' + r.data.etag + '"' }) : fail(r.error, 400);
  }

  if (request.method === 'DELETE') {
    const r = await call('s3Delete', payload, token);
    return r.ok ? json(r.data) : fail(r.error, 400);
  }

  return fail('Method not allowed', 405);
}

/* ---------------- published sites ---------------- */

const SITE_CACHE = 'public, max-age=60';
const ASSET_CACHE = 'public, max-age=31536000, immutable';

function siteHeaders(extra) {
  return { ...CORS, 'x-content-type-options': 'nosniff', ...extra };
}

function siteError(status, message) {
  return new Response(
    '<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>' + status + '</title>' +
    '<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;background:#FBFAF6;color:#14110F">' +
    '<div style="text-align:center"><div style="font-size:40px;font-weight:800">' + status + '</div>' +
    '<p style="color:#7A7367">' + message + '</p>' +
    '<p style="color:#A8A197;font-size:12px">gasBase hosting</p></div></body></html>',
    { status, headers: siteHeaders({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }) }
  );
}

async function handleSite(url, request) {
  const rest = url.pathname.slice(3).replace(/^\/+/, '');
  if (!rest) return Response.redirect(new URL('/', url).toString(), 302);
  const cut = rest.indexOf('/');
  const project = cut < 0 ? rest : rest.slice(0, cut);
  let rel = cut < 0 ? '' : rest.slice(cut + 1);
  if (!rel) rel = 'index.html';
  const site = url.searchParams.get('site') || 'default';

  /* public env as a script, so static pages can read window.__MB__ */
  if (rel === '__mb/env.js') {
    const e = await call('siteEnv', { project, site }, null);
    const body = 'window.__MB__=window.__MB__||{};window.__MB__.env=' +
      JSON.stringify(e.ok ? e.data : {}) + ';';
    return new Response(body, {
      headers: siteHeaders({ 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }),
    });
  }

  const r = await call('siteServe', { project, site, path: rel }, null);
  if (!r.ok) return siteError(404, 'الصفحة غير موجودة');

  const d = r.data || {};

  /* function mode: the stored handler answers the request itself */
  if (d.function) return runSiteFunction(url, request, project, site, d.function, rel);

  if (d.status === 404) {
    return new Response(d.html || 'not found', {
      status: 404,
      headers: siteHeaders({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }),
    });
  }

  const isHtml = /^text\/html/.test(d.mime || '');
  const hashed = /-[A-Za-z0-9_]{6,}\.(js|css|woff2?|png|jpg|svg|webp)$/.test(d.path || rel);
  const cache = isHtml ? 'public, max-age=0, must-revalidate' : (hashed ? ASSET_CACHE : SITE_CACHE);
  const headers = siteHeaders({
    'content-type': d.mime || 'application/octet-stream',
    'cache-control': cache,
    'x-mb-site': d.site || site,
    'x-mb-mode': d.mode || 'static',
  });
  if (d.etag) headers.etag = '"' + d.etag + '"';

  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  const body = d.base64 ? b64ToBytes(d.base64) : (d.text || '');
  return new Response(body, { status: 200, headers });
}

async function runSiteFunction(url, request, project, site, name, rel) {
  let body = '';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    try { body = await request.text(); } catch { body = ''; }
  }
  const req = {
    method: request.method,
    path: '/' + rel,
    url: url.toString(),
    query: Object.fromEntries(url.searchParams.entries()),
    headers: Object.fromEntries(request.headers.entries()),
    body,
  };
  const r = await call('siteFn', { project, site, name, req }, null);
  if (!r.ok) {
    return new Response(JSON.stringify({ error: r.error || 'function failed' }), {
      status: 500,
      headers: siteHeaders({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }),
    });
  }
  const d = r.data || {};
  const headers = siteHeaders({
    'content-type': d.type || 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-mb-fn': d.function || name,
    'x-mb-fn-ms': String(d.ms || 0),
  });
  Object.entries(d.headers || {}).forEach(([k, v]) => { if (!/^(content-length|transfer-encoding)$/i.test(k)) headers[k.toLowerCase()] = String(v); });
  return new Response(request.method === 'HEAD' ? null : (d.body || ''), { status: d.status || 200, headers });
}

/* ---------------- github → site (fetched at the edge, stored in Drive) ---------------- */

const GH_MAX_FILES = 250;
const GH_MAX_TOTAL = 12 * 1024 * 1024;
const GH_MAX_FILE = 5 * 1024 * 1024;

const TEXT_EXT = /\.(html?|css|js|mjs|cjs|json|txt|md|csv|svg|xml|webmanifest|map|ts|yml|yaml)$/i;

function detectFramework(paths) {
  const has = re => paths.some(p => re.test(p));
  if (has(/(^|\/)_next\//)) return 'next';
  if (has(/(^|\/)\.astro\/|(^|\/)_astro\//)) return 'astro';
  if (has(/(^|\/)_app\/immutable\//)) return 'sveltekit';
  if (has(/(^|\/)assets\/.+-[A-Za-z0-9_]{6,}\.(js|css)$/)) return 'vite';
  if (has(/(^|\/)index\.html$/)) return 'static';
  return 'static';
}

async function ghJson(url, token) {
  const h = { 'user-agent': 'gasBase', accept: 'application/vnd.github+json' };
  if (token) h.authorization = 'Bearer ' + token;
  const r = await fetch(url, { headers: h });
  if (!r.ok) throw new Error('GitHub ' + r.status + ': ' + (await r.text()).slice(0, 160));
  return r.json();
}


/* GitHub push → auto deploy.
   The HMAC secret never leaves Apps Script: GAS verifies the signature and
   hands back a short-lived signed publish token, the edge downloads the tree
   from GitHub, then GAS publishes those bytes into Drive. */
/* Google sign-in, verified at the edge.
   The browser gets an ID token from Google Identity Services; the edge checks it
   with Google (Workers can fetch, Apps Script may not be allowed to), then hands
   Apps Script an HMAC-signed profile so no external call is needed there. */
async function googleEdge(url, request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  let body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  const credential = body.credential || url.searchParams.get('credential') || '';
  if (!credential) return fail('لم يصل رمز Google', 400);

  const key = env.MB_EDGE_KEY || '';
  if (!key) return fail('مفتاح الحافة غير مضبوط على الـworker', 500);

  let info = null;
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
    if (r.ok) info = await r.json();
  } catch (e) { info = null; }
  if (!info || !info.email) return fail('رمز Google غير صالح', 401);
  if (String(info.email_verified) !== 'true') return fail('بريد Google غير موثّق', 401);

  const iat = Date.now();
  const msg = [info.email, info.name || '', info.sub || '', info.aud || '', iat].join('|');
  const enc = new TextEncoder();
  const ck = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', ck, enc.encode(msg));
  const sig = btoa(String.fromCharCode(...new Uint8Array(mac)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const res = await call('authGoogleEdge', {
    email: info.email, name: info.name || '', sub: info.sub || '', aud: info.aud || '', iat, sig,
  });
  if (!res || res.ok !== true) return fail((res && res.error) || 'تعذّر إنشاء الجلسة', 401);
  return json(res.data);
}

async function githubHook(url, request) {
  const project = url.pathname.replace(/^\/__mb\/hooks\/github\//, '').split('/')[0];
  if (request.method === 'GET') {
    return new Response('gasBase GitHub webhook\n\nPOST push events here with X-Hub-Signature-256.\n',
      { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  if (request.method !== 'POST') return fail('POST only', 405);
  if (!project) return fail('missing project', 404);
  const body = await request.text();
  if (!body) return fail('empty body');
  if (body.length > 2 * 1024 * 1024) return fail('payload too large', 413);
  const sig = request.headers.get('x-hub-signature-256') || '';
  const event = request.headers.get('x-github-event') || 'push';
  if (!sig) return json({ ok: false, error: 'missing X-Hub-Signature-256' }, 401);

  const v = await call('siteHookVerify', { project, body, sig, event }, null);
  if (!v.ok) return json(v, 400);
  const info = v.data || {};
  if (info.skipped) return json({ ok: true, skipped: info.skipped }, 200);

  try {
    const imp = await importRepo(info.repo, info.branch, info.root);
    const pub = await call('siteHookPublish', {
      project,
      site: info.site,
      token: info.token,
      files: imp.files,
      mode: info.mode || imp.mode,
      framework: imp.framework,
      sha: info.sha,
      branch: info.branch,
      repo: info.repo,
      root: info.root,
      commit: info.commit,
      by: info.by,
    }, null);
    return json(pub, pub.ok ? 200 : 400);
  } catch (e) {
    return json({ ok: false, error: String((e && e.message) || e) }, 400);
  }
}

/* Downloads a GitHub repo at a ref as a tarball (no API, no rate limit) and
   unpacks it in-memory. Shared by the manual deploy route and the push hook. */
async function importRepo(repo, ref, root) {
  if (!/[\w.-]+\/[\w.-]+/.test(String(repo || ''))) throw new Error('repo must be owner/name');
  const cleanRoot = String(root || '').replace(/^\/+|\/+$/g, '');
  const res = await fetch('https://codeload.github.com/' + repo + '/tar.gz/' + encodeURIComponent(ref || 'main'),
    { headers: { 'user-agent': 'gasBase' } });
  if (!res.ok) throw new Error('GitHub ' + res.status + ' for ' + ref);
  const raw = new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

  const dec = new TextDecoder();
  const files = [];
  let total = 0, skipped = 0;
  let off = 0, prefix = '';
  while (off + 512 <= raw.length) {
    const header = raw.subarray(off, off + 512);
    const name = dec.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(dec.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = off + 512;
    const body = raw.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g' || type === 'L') continue;
    if (type !== '0' && type !== '\0') continue;
    if (!prefix) prefix = name.split('/')[0] + '/';
    if (name.indexOf(prefix) !== 0) continue;
    const path = name.slice(prefix.length);
    if (!path || path.endsWith('/')) continue;
    if (/(^|\/)(node_modules|\.git)\//.test(path)) continue;
    if (cleanRoot && path.indexOf(cleanRoot + '/') !== 0) continue;
    const rel = cleanRoot ? path.slice(cleanRoot.length + 1) : path;
    if (!rel) continue;
    if (size > GH_MAX_FILE) { skipped++; continue; }
    if (files.length >= GH_MAX_FILES || total + size > GH_MAX_TOTAL) { skipped++; continue; }
    total += size;
    if (TEXT_EXT.test(rel)) files.push({ path: rel, content: dec.decode(body) });
    else files.push({ path: rel, content: bytesToB64(body), encoding: 'base64' });
  }
  if (!files.length) throw new Error('no files under ' + (cleanRoot || '/'));
  const framework = detectFramework(files.map(f => f.path));
  return { files, bytes: total, framework, skipped, mode: framework === 'static' ? 'static' : 'spa' };
}

async function githubDeploy(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'POST') return fail('POST only', 405);
  let body = {};
  try { body = await request.json(); } catch { return fail('Body must be JSON'); }
  const { project, repo, branch = 'main', root = '', site = 'default', token, preview } = body;
  if (!project) return fail('"project" is required');
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo || ''))) return fail('repo must be owner/name');

  const me = await call('devMe', {}, token || null);
  if (!me.ok) return fail(me.error || 'unauthorized', 401);

  const cleanRoot = String(root || '').replace(/^\/+|\/+$/g, '');
  try {
    const imp = await importRepo(repo, branch, cleanRoot);
    const files = imp.files;
    const total = imp.bytes;
    const framework = imp.framework;

    if (preview) {
      return json({
        repo, branch, root: cleanRoot, framework, total: files.length,
        files: files.map(f => f.path).slice(0, 40), bytes: total, skipped: imp.skipped || 0,
      });
    }

    const mode = body.mode || (framework === 'static' ? 'static' : 'spa');
    const pub = await call('sitePublish', { project, site, files, mode, framework }, token);
    if (!pub.ok) return fail(pub.error || 'publish failed', 400);

    await call('siteSourceSet', {
      project, site, repo, branch, root: cleanRoot,
      sha: tree.sha || '', framework, files: files.length,
    }, token);

    return json({
      site, framework, mode, files: files.length, bytes: total,
      commit: (tree.sha || '').slice(0, 10),
      url: 'https://gasbase.pages.dev/s/' + project + '/',
    });
  } catch (e) {
    return fail(String(e.message || e), 400);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api') {
      let raw = await request.text();
      const headerKey = request.headers.get('x-mb-key');
      if (headerKey) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.payload && !parsed.payload.key && !parsed.payload.apikey) {
            parsed.payload.apikey = headerKey;
            raw = JSON.stringify(parsed);
          }
        } catch { /* not JSON: forward untouched */ }
      }
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: raw,
      });
      const h = new Headers(res.headers);
      for (const [k, v] of Object.entries(CORS)) h.set(k, v);
      h.set('cache-control', 'no-store');
      return new Response(res.body, { status: 200, headers: h });
    }

    if (path === '/sql') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      let body = {};
      try { body = await request.json(); } catch { return fail('Body must be JSON: {project, sql, token}'); }
      if (!body.project || !body.sql) return fail('Both "project" and "sql" are required');
      const r = await call('sql', { project: body.project, sql: body.sql, apikey: body.key }, body.token || null);
      return r.ok ? json(r.data) : fail(r.error, 400);
    }

    if (path === '/rt') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      let body = {};
      try { body = await request.json(); } catch { return fail('Body must be JSON: {project, since, wait}'); }
      if (!body.project) return fail('"project" is required');
      const action = body.snapshot ? 'rtSnapshot' : body.history ? 'rtHistory' : 'rtPoll';
      const r = await call(action, { ...body, apikey: body.key }, body.token || null);
      return r.ok
        ? json(r.data, 200, { 'x-mb-cursor': String((r.data && r.data.cursor) || '') })
        : fail(r.error, 400);
    }

    if (path === '/s3' || path.startsWith('/s3/')) return handleS3(url, request);

    if (path === '/mcp' || path.startsWith('/mcp/')) {
      return handleMcp(url, request, { call, json, fail, CORS });
    }

    /* published sites: /s/<project>/<path>
       The bytes live in Drive; the edge resolves the file, applies the site's
       mode (static / spa / function) and answers with real headers. */
    if (path === '/__mb/oauth/google') return googleEdge(url, request, env);
    if (path === '/api/github/deploy') return githubDeploy(request);
    if (path.startsWith('/__mb/hooks/github/')) return githubHook(url, request);

    if (path === '/s' || path.startsWith('/s/')) return handleSite(url, request);

    const asset = await env.ASSETS.fetch(request);
    // the console is a single HTML file that changes often: never let a browser
    // or the CDN serve a stale copy of it
    const ctype = asset.headers.get('content-type') || '';
    if (ctype.indexOf('text/html') >= 0) {
      const h = new Headers(asset.headers);
      h.set('cache-control', 'no-store, must-revalidate');
      return new Response(asset.body, { status: asset.status, headers: h });
    }
    return asset;
  },
};
