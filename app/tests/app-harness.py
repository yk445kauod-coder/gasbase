#!/usr/bin/env python3
"""Mount the real App() with a stubbed google.script.run and report post-login crashes."""
import re, pathlib

SRC = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path('/workspace/tools/melonbase-logo/app-harness.html')

ui = (SRC / 'Ui.html').read_text()
js = re.search(r'<script>\n(.*)\n</script>', (SRC / 'App.html').read_text(), re.S).group(1)
js = js.replace("ReactDOM.createRoot(document.getElementById('root'))",
                "ReactDOM.createRoot(document.createElement('div'))")
head = ui.split('<body>')[0]

MOCK = """
const MOCK = {
  masterStatus: { configured: true, webAppUrl: 'https://x', edge: true, edgeHost: 'h' },
  projects: [{ id: 'p1', name: 'Demo', anonKey: 'a', serviceKey: 's', createdAt: '2025-01-01' }],
  projectCreate: { id: 'p2', name: 'New', anonKey: 'a', serviceKey: 's' },
  projectStats: { tables: 1, rows: 3, files: 0, sizeMb: 0.1 },
  tables: [{ name: 'users', columns: [{ name: 'id', type: 'text' }], read: 'public', write: 'auth', rows: 2 }],
  rows: [{ id: 'r1', name: 'A' }],
  stats: { total: 1, page: 1, pages: 1 },
  users: [], files: { files: [], folders: [] }, siteList: [],
  platformOverview: { developers: 1, active: 1, projects: 1, mrr: 9, arr: 108,
    byPlan: { free: 1 }, plans: { free: { label: 'Free', price: 0 } }, recent: [] },
  platformDevelopers: [], platformEdgeConfig: { configured: false },
  agentManifest: { tools: [], version: 1 }, projectExport: { tables: {} },
  authInfo: { google: false, signup: true },
  health: { ok: true }, masterLogin: { token: 'T' }, devLogin: { token: 'D', role: 'dev' }
};
const run = {
  __ok: null, __fail: null,
  withSuccessHandler(f) { this.__ok = f; return this; },
  withFailureHandler(f) { this.__fail = f; return this; },
  api(action) {
    window.__log = window.__log || [];
    window.__log.push(action);
    const data = MOCK[action] !== undefined ? MOCK[action] : {};
    /* handlers are captured per call: google.script.run hands out one pair at a time */
    const ok = this.__ok, bad = this.__fail;
    this.__ok = null; this.__fail = null;
    setTimeout(() => {
      try { if (ok) ok({ ok: true, data }); }
      catch (e) { window.__log.push('handler-threw:' + e.message); if (bad) bad(e); }
    }, 0);
  }
};
window.google = { script: { run, host: { close() {}, setHeight() {} } } };
if (!/anon/.test(location.search)) window.__mb_mem = { mb_token: 'T', mb_role: 'master' };
try { localStorage.setItem('mb_token', 'T'); localStorage.setItem('mb_role', 'master'); } catch (e) {}
"""

DRIVER = """
const hits = [];
class HBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(e) { return { err: e }; }
  componentDidCatch(e) { hits.push(String(e && e.message || e)); }
  render() { return this.state.err ? null : this.props.children; }
}
window.addEventListener('error', e => hits.push('window:' + e.message));
window.addEventListener('unhandledrejection', e => hits.push('promise:' + (e.reason && e.reason.message || e.reason)));
const mount = document.createElement('div');
document.body.appendChild(mount);
try {
  ReactDOM.createRoot(mount).render(html`<${HBoundary}><${App}/></${HBoundary}>`);
} catch (e) { hits.push('render:' + e.message); }
setTimeout(() => {
  const txt = (mount.innerText || '').replace(/\\s+/g, ' ').slice(0, 300);
  document.getElementById('out').textContent = JSON.stringify(
    { crashed: hits, calls: window.__log || [], rendered: txt.length > 0, text: txt }, null, 1);
  document.title = 'HARNESS DONE';
}, 2500);
"""

html_doc = head + """<body>
<div id="root"></div>
<pre id="out" style="position:fixed;top:0;left:0;right:0;z-index:99999;background:#fff;color:#000;font:12px ui-monospace;padding:12px;white-space:pre-wrap;max-height:60vh;overflow:auto"></pre>
<script>window.onerror = function (m, s, l, c) { var o = document.getElementById('out'); if (o) o.textContent = 'RUNTIME: ' + m + ' @' + l + ':' + c; };</script>
<script>""" + MOCK + "\n" + js + """
</script>
<script>""" + DRIVER + """</script>
</body></html>"""

OUT.write_text(html_doc)
print('app harness built:', len(html_doc), 'chars')
