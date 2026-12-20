#!/usr/bin/env python3
"""Builds a browser harness that renders every page in isolation and reports crashes."""
import re, os

D = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
app = open(os.path.join(D, 'App.html')).read()
ui = open(os.path.join(D, 'Ui.html')).read()

js = re.search(r'<script>\n(.*)\n</script>\s*$', app, re.S).group(1)
# keep the app code intact but mount it into a detached node so it cannot
# steal #root from the harness
js = js.replace("ReactDOM.createRoot(document.getElementById('root'))",
                "ReactDOM.createRoot(document.createElement('div'))")

head = ui.split('<body>')[0]
head = head.replace('<?!= include(\'App\') ?>', '')

harness = head + """
<body>
<div id="root"></div>
<pre id="out" style="font:12px ui-monospace;padding:16px;white-space:pre-wrap"></pre>
<script>
window.onerror = function (m, s, l, c) {
  var o = document.getElementById('out');
  if (o) o.textContent = 'RUNTIME ERROR: ' + m + ' @' + (s || '').slice(-30) + ':' + l + ':' + c;
};
setTimeout(function () {
  var o = document.getElementById('out');
  if (o && !o.textContent) o.textContent = 'TIMEOUT: driver did not finish (htm=' + (typeof htm) + ' react=' + (typeof React) + ' pages=' + (typeof TablesPage) + ')';
}, 9000);
</script>
<script>
""" + js + """
</script>
<script>
const log = [];
const mockData = {
  masterStatus: { configured: true, webAppUrl: 'https://example.com/exec' },
  projects: [{ id: 'p1', name: 'demo', anonKey: 'anon_x', serviceKey: 'svc_x' }],
  tables: [{ name: 'posts', rows: 2, columns: [{ name: 'title', type: 'text' }] }],
  rows: { rows: [{ id: 'r1', title: 'hello', _created: '2026-01-01' }], total: 1, columns: [{ name: 'title', type: 'text' }] },
  changes: { seq: 1, events: [] },
  files: { files: [], folders: [] },
  users: [],
  projectStats: { tables: 1, rows: 1, files: 0, bytes: 0, users: 0 },
  agentManifest: { endpoint: 'https://x/exec', project: 'p1', keys: { anon: 'a', service: 's' },
    tools: [{ name: 'mb_x', desc: 'd' }],
    mcp: { gasbase: { command: 'node', args: [], env: {} } },
    mcpNpx: { gasbase: { command: 'npx', args: [], env: {} } },
    prompt: 'prompt' },
  siteList: [], projectExport: { tables: {} },
  platformOverview: { developers: 2, active: 2, projects: 3, mrr: 38, arr: 456, byPlan: { free: 1, pro: 1 }, plans: { free: { label: 'Free', price: 0 } }, recent: [] },
  platformDevelopers: [{ id: 'd1', name: 'A', email: 'a@b.c', plan: 'pro', status: 'active', projectsCount: 2 }],
  platformEdgeConfig: { configured: true, host: 'gasbase.yk445kauod.workers.dev', account: 'x', namespace: 'y' }
};
const noop = () => {};
const ctx = {
  token: 't', webapp: 'https://x/exec',
  projects: mockData.projects, project: mockData.projects[0],
  tables: mockData.tables, table: 'posts',
  rows: mockData.rows.rows, columns: mockData.rows.columns, total: 1,
  page: 0, pageSize: 25, q: '', sort: '', rowsLoading: false,
  drawer: { id: 'r1', title: 'x' }, modal: { kind: 'newTable' }, pal: false,
  toasts: [], theme: 'light', live: false, pending: 0,
  stats: mockData.projectStats, users: [], files: { files: [], folders: [] },
  folder: '', sel: null, view: 'tables',
  setView: noop, setPage: noop, setPageSize: noop, setQ: noop, setSort: noop,
  setDrawer: noop, setModal: noop, setPal: noop, setTheme: noop, setLive: noop,
  setStats: noop, setUsers: noop, setFiles: noop, setFolder: noop, setSel: noop,
  setTable: noop, switchProject: noop, loadTables: () => Promise.resolve([]),
  loadRows: noop, loadUsers: noop, loadFiles: noop, loadStats: noop,
  saveRow: noop, insertRow: noop, deleteRow: noop, createProject: noop,
  createTable: noop, alterTable: noop, dropTable: noop, uploadFile: noop,
  deleteFile: noop, shareFile: noop, addUser: noop, deleteUser: noop,
  renameProject: noop, rotateKeys: noop, deleteProject: noop,
  exportCsv: noop, importCsv: noop, openAddRow: noop, toast: noop, auth: noop,
  call: (action) => Promise.resolve(mockData[action] !== undefined ? mockData[action] : {}),
  run: (action) => Promise.resolve(mockData[action] !== undefined ? mockData[action] : {})
};

class HBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(e) { return { err: e }; }
  componentDidCatch(e) { window.__BOUNDARY = (window.__BOUNDARY || []).concat([String((e && e.message) || e)]); }
  render() { return this.state.err ? null : this.props.children; }
}

const emptyCtx = Object.assign({}, ctx, {
  project: null, projects: [], tables: [], table: null, rows: [], columns: [],
  total: 0, stats: null, users: [], files: { files: [], folders: [] }, drawer: null,
  call: () => Promise.resolve({}), run: () => Promise.resolve({}),
  modal: { kind: 'newTable' }, pal: true, drawer: { id: 'r1', title: 'hello' },
  columns: [{ name: 'title', type: 'text' }]
});

const pages = { TablesPage, SqlPage, QueryPage, StoragePage, BucketsPanel, UsersPage, ApiPage, SettingsPage, SitesPage, AgentsPage, Tour, MobileNav, ModalHost, Palette, RowDrawer };
const mount = document.createElement('div');
document.body.appendChild(mount);
const root = ReactDOM.createRoot(mount);

function attempt(name, c) {
  const Comp = pages[name];
  if (!Comp) return { name, ok: false, err: 'component missing' };
  window.__BOUNDARY = [];
  const spy = console.error;
  console.error = () => {};
  try {
    root.render(html`<${HBoundary}><${Comp} ctx=${c} /></${HBoundary}>`);
  } catch (e) { window.__BOUNDARY.push(String(e.message)); }
  console.error = spy;
  return { name, ctx: c.project ? 'full' : 'empty' };
}

(async () => {
  const results = [];
  for (const variant of [ctx, emptyCtx]) {
    for (const name of Object.keys(pages)) {
      const r = attempt(name, variant);
      await new Promise(res => setTimeout(res, 90));
      r.caught = (window.__BOUNDARY || []).slice();
      results.push(r);
    }
  }
  const boundaryHits = results.filter(r => r.caught.length);
  window.__RESULTS = results;
  document.getElementById('out').textContent = JSON.stringify({
    crashed: boundaryHits.map(r => r.name + '/' + r.ctx + ': ' + r.caught.join(' | ')),
    total: results.length
  }, null, 1);
  document.title = 'HARNESS DONE';
})();
</script>
</body></html>"""

out = os.path.join(D, 'tests', 'harness.html')
open(out, 'w').write(harness)
print('harness built:', len(harness), 'chars')
