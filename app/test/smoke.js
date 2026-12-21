/*
 * Offline smoke test: loads the Apps Script sources in Node against an in-memory
 * Drive, so a missing wrapper method fails here instead of in production.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..');
const FOLDER = 'application/vnd.google-apps.folder';
let seq = 0;
const files = new Map();

function mk(name, mimeType, parents, content) {
  const id = 'F' + (++seq);
  const f = { id, name, mimeType, parents: parents ? [parents] : [], trashed: false, content: content || '' };
  files.set(id, f);
  return f;
}

function list(q) {
  const parent = (q.match(/'(F\d+)' in parents/) || [])[1];
  const name = (q.match(/name = '([^']+)'/) || [])[1];
  const wantFolder = /mimeType = 'application\/vnd\.google-apps\.folder'/.test(q);
  const notFolder = /mimeType != 'application\/vnd\.google-apps\.folder'/.test(q);
  return [...files.values()].filter(f =>
    !f.trashed &&
    (!parent || f.parents.includes(parent)) &&
    (!name || f.name === name) &&
    (!wantFolder || f.mimeType === FOLDER) &&
    (!notFolder || f.mimeType !== FOLDER));
}

const it = (items, wrap) => { let i = 0; return { hasNext: () => i < items.length, next: () => wrap(items[i++]) }; };

function folderObj(m) {
  return {
    getId: () => m.id,
    getName: () => m.name,
    isTrashed: () => !!m.trashed,
    setTrashed: v => { m.trashed = !!v; },
    createFolder: name => folderObj(mk(name, FOLDER, m.id)),
    createFile: (a, b, c) => {
      const isBlob = a && typeof a === 'object' && typeof a.getDataAsString === 'function';
      const name = typeof a === 'string' ? a : (isBlob ? a.getName() : 'file');
      const body = typeof a === 'string' ? b : (isBlob ? a.getDataAsString() : '');
      return fileObj(mk(name, c || 'text/plain', m.id, body === undefined ? '' : String(body)));
    },
    getFiles: () => it(list("'" + m.id + "' in parents").filter(f => f.mimeType !== FOLDER), fileObj),
    getFolders: () => it(list("'" + m.id + "' in parents").filter(f => f.mimeType === FOLDER), folderObj),
    getFoldersByName: n => it(list("name = '" + n + "' and '" + m.id + "' in parents").filter(f => f.mimeType === FOLDER), folderObj),
    getFilesByName: n => it(list("name = '" + n + "' and '" + m.id + "' in parents").filter(f => f.mimeType !== FOLDER), fileObj),
  };
}

function fileObj(m) {
  return {
    getId: () => m.id,
    getName: () => m.name,
    isTrashed: () => !!m.trashed,
    getMimeType: () => m.mimeType,
    getSize: () => (m.content || '').length,
    getLastUpdated: () => new Date(),
    getUrl: () => 'https://drive.example/' + m.id,
    getBlob: () => ({ getDataAsString: () => m.content, getBytes: () => [], setName() { return this; } }),
    setContent: t => { m.content = String(t); },
    setName: n => { m.name = n; },
    setTrashed: v => { m.trashed = !!v; },
    moveTo: f => { m.parents = [f.getId()]; },
    setSharing: () => {},
    addViewer: () => {},
    addEditor: () => {},
  };
}

const mockDrive = {
  Access: { ANYONE: 'anyone', ANYONE_WITH_LINK: 'anyone', DOMAIN_WITH_LINK: 'domain' },
  Permission: { VIEW: 'reader', EDIT: 'writer', COMMENT: 'commenter' },
  getFolderById: id => { const f = files.get(id); if (!f) throw new Error('Drive 404 ' + id); return folderObj(f); },
  fromMeta: m => { const f = files.get(m.id); if (!f) throw new Error('Drive 404 ' + m.id); return folderObj(f); },
  getFileById: id => { const f = files.get(id); if (!f) throw new Error('Drive 404 ' + id); return fileObj(f); },
  createFolder: name => folderObj(mk(name, FOLDER, null)),
  getFoldersByName: name => it(list("name = '" + name + "'").filter(f => f.mimeType === FOLDER), folderObj),
};

const props = new Map();
const uprops = new Map();
const cache = new Map();
const blob = (d, t, n) => ({ getDataAsString: () => String(d), getBytes: () => [], getContentType: () => t, getName: () => n, setName() { return this; } });

const sandbox = {
  console, JSON, Math, Date, Number, String, Boolean, Object, Array, Error, RegExp, isNaN, parseInt, parseFloat,
  Utilities: {
    getUuid: () => 'uuid' + (++seq) + '-0000-0000-0000-000000000000',
    newBlob: blob,
    base64Encode: s => Buffer.from(String(s)).toString('base64'),
    base64Decode: s => Buffer.from(String(s), 'base64').toString(),
    computeHmacSha256Signature: () => [1, 2, 3, 4],
    computeDigest: () => [1, 2, 3, 4],
    base64EncodeWebSafe: b => Buffer.from(b).toString('base64url'),
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    formatDate: () => '2026-12-18T00:00:00Z',
    sleep: () => {},
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: k => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => { props.set(k, v); },
      deleteProperty: k => { props.delete(k); },
      getProperties: () => Object.fromEntries(props),
    }),
    getUserProperties: () => ({
      getProperty: k => (uprops.has(k) ? uprops.get(k) : null),
      setProperty: (k, v) => { uprops.set(k, v); },
      deleteProperty: k => { uprops.delete(k); },
    }),
  },
  CacheService: {
    getScriptCache: () => ({
      get: k => (cache.has(k) ? cache.get(k) : null),
      put: (k, v) => { cache.set(k, String(v)); },
      remove: k => { cache.delete(k); },
    }),
  },
  Session: {
    getActiveUser: () => ({ getEmail: () => 'owner@example.com' }),
    getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
    getScriptTimeZone: () => 'UTC',
  },
  ScriptApp: { getOAuthToken: () => 'tok', getService: () => ({ getUrl: () => 'https://example/exec' }) },
  UrlFetchApp: {
    fetch: () => ({
      getResponseCode: () => 200,
      getContentText: () => '{}',
      getBlob: () => blob('{}', 'application/json', 'x'),
    }),
  },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {}, waitLock: () => {} }) },
  Logger: { log: () => {} },
  HtmlService: { createHtmlOutput: () => ({ setTitle() { return this; }, setXFrameOptionsMode() { return this; }, getContent() { return ''; }, addMetaTag() { return this; } }),
    XFrameOptionsMode: { ALLOWALL: 1 } },
};
sandbox.global = sandbox;
vm.createContext(sandbox);

for (const f of fs.readdirSync(DIR).filter(n => n.endsWith('.gs'))) {
  vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), sandbox, { filename: f });
}
sandbox.DRV = mockDrive;

const run = (label, fn) => {
  try {
    const out = fn();
    const text = out === undefined ? '' : '  ' + JSON.stringify(out).slice(0, 140);
    console.log('ok   ' + label + text);
  } catch (e) {
    console.log('FAIL ' + label + '  ' + e.message);
    process.exitCode = 1;
  }
};

run('root_', () => sandbox.root_().getName());
run('devGoogle', () => !!sandbox.api('devGoogle', {}, '').ok);
run('projects empty', () => sandbox.api('projects', {}, ''));
run('create project', () => sandbox.projectCreate_('smoke').id);
run('projects one', () => sandbox.projectsAll_().length);
run('create table', () => sandbox.tableCreate_(sandbox.projectsAll_()[0].id, 'posts', [{ name: 'title', type: 'text' }], {}).name);
run('insert rows', () => sandbox.rowsInsert_(sandbox.projectsAll_()[0].id, 'posts', [{ title: 'hi' }], 'smoke').inserted);
run('sql select', () => sandbox.api('sql', { project: sandbox.projectsAll_()[0].id, sql: 'select * from posts;' }, ''));
run('health probe', () => sandbox.api('health', {}, ''));
run('instance', () => sandbox.api('instance', {}, ''));
const pid0 = () => sandbox.projectsAll_()[0].id;
run('publish v1', () => sandbox.sitePublish_(pid0(), { site: 'default', files: [{ path: 'index.html', content: 'v1' }] }).written);
run('publish v2', () => sandbox.sitePublish_(pid0(), { site: 'default', files: [{ path: 'index.html', content: 'v2' }] }).written);
run('deploys listed', () => sandbox.siteDeploys_(pid0(), 'default').length);
run('rollback', () => sandbox.siteRollback_(pid0(), 'default', 1).restored);
run('content after rollback', () => sandbox.siteReadFile_(pid0(), 'default', 'index.html').text);
run('folder delete', () => sandbox.siteFolderDelete_(pid0(), 'default', 'index.html').deleted);

run('usage', () => sandbox.projectUsage_(pid0()));
run('analytics push', () => sandbox.analyticsPush_(pid0(), 'pageview', 3).total);
run('analytics summary', () => sandbox.analyticsSummary_(pid0()).total);
run('log push', () => sandbox.logPush_(pid0(), 'error', 'boom', { a: 1 }).kept);
run('log list', () => sandbox.logsList_(pid0()).length);
run('log clear', () => sandbox.logsClear_(pid0()).cleared);
run('signup for reset', () => !!sandbox.authSignup_(pid0(), 'a@b.c', 'pass12345'));
let rcode = '';
run('reset code', () => { rcode = sandbox.authResetCode_(pid0(), 'a@b.c').code; return rcode.length; });
run('reset applies', () => sandbox.authReset_(pid0(), 'a@b.c', rcode, 'newpass123').ok);
run('reset logs in', () => !!sandbox.authLogin_(pid0(), 'a@b.c', 'newpass123'));
run('bad code rejected', () => { try { sandbox.authReset_(pid0(), 'a@b.c', '999999', 'x1234567'); return false; } catch (e) { return true; } });
run('repair picks richest copy', () => {
  const root = sandbox.root_();
  const empty = root.createFile('projects.json', JSON.stringify({ projects: [] }), 'application/json');
  sandbox.idxSet_('fid:' + root.getId() + ':projects.json', empty.getId());
  sandbox.cachePut_('j:' + root.getId() + ':projects.json', { projects: [] });
  return (sandbox.projectsIndex_().projects || []).length;
});
run('empty copies trashed', () => {
  const root = sandbox.root_();
  const it = root.getFilesByName('projects.json');
  let live = 0;
  while (it.hasNext()) if (!it.next().isTrashed()) live++;
  return live;
});
run('readJson_ twice', () => {
  const r = sandbox.root_();
  return [sandbox.readJson_(r, 'projects.json', { projects: [] }).projects.length,
          sandbox.readJson_(r, 'projects.json', { projects: [] }).projects.length];
});
