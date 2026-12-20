/**
 * Project registry. One Drive folder per project holds its db, files and auth data.
 */

function projectsIndex_() {
  var root = root_();
  var idx = readJson_(root, 'projects.json', { projects: [] });
  if ((idx.projects || []).length) return idx;
  /* Concurrent first writes left several projects.json copies in the same
     folder and reads pinned whichever one Drive listed first — often an empty
     one, which looked like every project had vanished. Take the richest copy. */
  var repaired = projectsRepair_(root);
  if (repaired) return repaired;
  /* The pinned root can be an empty leftover from an older build (melonBase /
     GasBase / gasBase all match the same name). Prefer a sibling that still
     holds projects, and re-pin so later writes land there too. */
  var it = DRV.getFoldersByName(ROOT), best = null;
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed() || f.getId() === root.getId()) continue;
    var list = projectsIn_(f);
    if (list.length && (!best || list.length > best.list.length)) best = { folder: f, list: list };
  }
  if (!best) return idx;
  idxSet_('root', best.folder.getId());
  cachePut_('root', best.folder.getId(), CACHE_TTL_ID);
  cacheDrop_('j:' + best.folder.getId() + ':projects.json');
  return { projects: best.list };
}

function projectsSave_(idx) { writeJson_(root_(), 'projects.json', idx); return idx; }

function projectsAll_() { return projectsIndex_().projects; }

function projectGet_(id) {
  var list = projectsAll_();
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  throw new Error('Project not found: ' + id);
}

function projectCreate_(name, owner) {
  var clean = String(name || '').trim();
  if (!clean) throw new Error('Project name is required');
  var idx = projectsIndex_();
  var id = 'p' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  var project = {
    id: id, name: clean, createdAt: now_(), region: 'drive-global', owner: owner || null,
    anonKey: key_('anon'), serviceKey: key_('svc')
  };
  var folder = root_().createFolder('p_' + id);
  cachePut_('pf:' + id, folder.getId(), CACHE_TTL_ID);
  idx.projects.push(project);
  projectsSave_(idx);
  return project;
}

function projectRename_(id, name) {
  var idx = projectsIndex_();
  for (var i = 0; i < idx.projects.length; i++) {
    if (idx.projects[i].id === id) {
      idx.projects[i].name = String(name).trim() || idx.projects[i].name;
      projectsSave_(idx);
      return idx.projects[i];
    }
  }
  throw new Error('Project not found');
}

function projectRotateKeys_(id) {
  var idx = projectsIndex_();
  for (var i = 0; i < idx.projects.length; i++) {
    if (idx.projects[i].id === id) {
      idx.projects[i].anonKey = key_('anon');
      idx.projects[i].serviceKey = key_('svc');
      projectsSave_(idx);
      return idx.projects[i];
    }
  }
  throw new Error('Project not found');
}

function projectDelete_(id) {
  var idx = projectsIndex_();
  var kept = idx.projects.filter(function (p) { return p.id !== id; });
  if (kept.length === idx.projects.length) throw new Error('Project not found');
  var pkey = 'd:' + root_().getId() + ':p_' + id;
  var pid_ = cacheGet_(pkey) || idxGet_(pkey);
  if (pid_) { try { DRV.getFolderById(pid_).setTrashed(true); } catch (e) { /* already gone */ } }
  idxDel_(pkey); cacheDrop_(pkey); cacheDrop_('pf:' + id);
  idx.projects = kept;
  projectsSave_(idx);
  return { deleted: id };
}

function projectStats_(id) {
  var folder = projectFolder_(id);
  var u = projectUsage_(id);
  var users = readJson_(sub_(folder, 'auth'), 'users.json', { users: [] }).users.length;
  var folderUrl = '';
  try { folderUrl = folder.getUrl(); } catch (e) {
    try { folderUrl = 'https://drive.google.com/drive/folders/' + folder.getId(); } catch (e2) {}
  }
  return {
    tables: u.tables, rows: u.rows, files: u.files + u.siteFiles, bytes: u.bytes,
    storageFiles: u.files, siteFiles: u.siteFiles, users: users, folderUrl: folderUrl
  };
}

/** Rebuilds the index from the richest projects.json copy in the root folder. */
function projectsRepair_(root) {
  var it = root.getFilesByName('projects.json'), best = null, bestSize = -1, all = [];
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed()) continue;
    var size = 0;
    try { size = f.getSize(); } catch (e) {}
    all.push({ file: f, size: size });
    if (size > bestSize) { best = f; bestSize = size; }
  }
  if (!best || bestSize <= 20) return null;
  var val;
  try { val = JSON.parse(best.getBlob().getDataAsString()); } catch (e) { return null; }
  if (!(val.projects || []).length) return null;
  all.forEach(function (x) {
    if (x.file.getId() === best.getId() || x.size > 20) return;
    try { x.file.setTrashed(true); } catch (e) { /* already gone */ }
  });
  var key = 'fid:' + root.getId() + ':projects.json';
  idxSet_(key, best.getId());
  cachePut_(key, best.getId(), CACHE_TTL_ID);
  cachePut_('j:' + root.getId() + ':projects.json', val);
  return val;
}
