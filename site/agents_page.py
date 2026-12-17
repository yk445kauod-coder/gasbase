# -*- coding: utf-8 -*-
"""Render /agents/ — English, one verified method per agent."""
import io, re, html as H
from agents_data import AGENTS, NOT_CLIENTS, WHATSAPP

APP = io.open('/workspace/tools/gasbase/App.html', encoding='utf-8').read()
BLK = APP[APP.index('const AGENT_ICONS = {'):]
URIS = {m.group(1): m.group(2) for m in re.finditer(r"\n  '?([\w]+)'?: \{ src: '([^']+)', from: '[^']+' \}", BLK)}
PATHS = {m.group(1): (m.group(3), m.group(2)) for m in re.finditer(r"\n  '?([\w]+)'?: \{ p: '([^']+)', c: '([^']+)' \}", BLK)}

def logo(a, size=22):
    icon = a.get('icon')
    if icon in URIS:
        return '<img src="%s" width="%d" height="%d" alt="" loading="lazy">' % (URIS[icon], size, size)
    if icon in PATHS:
        c, p = PATHS[icon]
        return '<svg viewBox="0 0 24 24" width="%d" height="%d" fill="%s" aria-hidden="true"><path d="%s"/></svg>' % (size, size, c, p)
    label = a.get('mono') or a['name'][:2]
    return '<span class="mono" style="background:%s">%s</span>' % (a.get('color', '#4A4740'), label)

def card(a):
    return f'''
  <article class="card" id="{a['id']}">
    <header>
      <span class="logo">{logo(a)}</span>
      <h3>{H.escape(a['name'])}</h3>
      <span class="kind">{a['kind']}</span>
    </header>
    <p class="where"><span>Where</span>{H.escape(a['where'])}</p>
    <div class="code"><button class="copy" data-t="{a['id']}">Copy</button>
      <pre id="{a['id']}-c">{H.escape(a['code'])}</pre></div>
    <p class="note">{H.escape(a['note'])}</p>
    <p class="src">docs · <span>{H.escape(a['src'])}</span></p>
  </article>'''

rail = "\n".join(
    f'<a class="av" href="#{a["id"]}" title="{H.escape(a["name"])}">{logo(a, 20)}</a>' for a in AGENTS)

groups = [("Terminal agents", "Terminal"), ("Editors & extensions", "Editor"), ("Apps & cloud agents", "App")]
sections = []
for title, kind in groups:
    items = [a for a in AGENTS if a['kind'] == kind or (kind == 'Editor' and a['kind'] == 'Extension')]
    if items:
        sections.append(f'<h2 class="sec">{title}</h2>\n<div class="grid">' + "".join(card(a) for a in items) + '</div>')

wa_list = "\n".join(f'<li><b>{H.escape(n)}</b><span>{H.escape(d)}</span></li>' for n, d in WHATSAPP)
not_clients = "\n".join(f'<li><b>{H.escape(n)}</b><span>{H.escape(d)}</span></li>' for n, d in NOT_CLIENTS)

PAGE = '''<!doctype html><html lang="en" dir="ltr"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>gasBase — connect your agent</title>
<meta name="description" content="The exact MCP setup for 19 agents, each with its own config file and syntax.">
<style>
:root{--paper:#FBFAF7;--ink:#111110;--ink2:#4A4740;--ink3:#8A857B;--line:#E8E4DB;--line2:#F1EEE7;
--melon:#E8452F;--code:#14130F;--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);
  font:16px/1.6 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;
  -webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
.wrap{max-width:1120px;margin:0 auto;padding:0 28px}
header.top{position:sticky;top:0;z-index:20;background:rgba(251,250,247,.86);backdrop-filter:blur(12px);
  border-bottom:1px solid var(--line)}
header.top .wrap{display:flex;align-items:center;gap:20px;height:64px}
.brand{font-weight:750;letter-spacing:-.02em;font-size:17px}
.brand b{color:var(--melon)}
nav.top{margin-left:auto;display:flex;gap:22px;font-size:13.5px;font-weight:550;color:var(--ink2)}
nav.top a:hover{color:var(--ink)}
h1{font-size:clamp(30px,4.6vw,52px);line-height:1.04;letter-spacing:-.035em;margin:64px 0 14px;font-weight:750}
h1 em{font-style:normal;color:var(--melon)}
.lede{font-size:17px;color:var(--ink2);max-width:60ch;margin:0 0 30px}
.setup{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;
  border:1px solid var(--line);border-radius:16px;padding:16px;background:#fff;margin-bottom:34px}
.setup label{display:block;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ink3);margin-bottom:6px}
.setup input{width:100%;font:inherit;font-size:13.5px;padding:9px 11px;border:1px solid var(--line);border-radius:9px;background:var(--paper);font-family:var(--mono)}
.setup input:focus{outline:none;border-color:var(--melon);background:#fff}
.rail{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 44px}
.rail .av{width:40px;height:40px;border-radius:11px;border:1px solid var(--line);background:#fff;
  display:grid;place-items:center;transition:transform .16s,border-color .16s,box-shadow .16s}
.rail .av:hover{transform:translateY(-2px);border-color:#D9D3C6;box-shadow:0 6px 16px -10px rgba(0,0,0,.4)}
.rail .av img,.rail .av svg{width:20px;height:20px;object-fit:contain}
.rail .av .mono{width:20px;height:20px;border-radius:6px;color:#fff;display:grid;place-items:center;
  font:750 9px/1 ui-sans-serif,system-ui}
.rail .av .dot{width:8px;height:8px;border-radius:99px;background:var(--line)}
.sec{font-size:12px;font-weight:750;letter-spacing:.1em;text-transform:uppercase;color:var(--ink3);
  margin:46px 0 16px;padding-bottom:10px;border-bottom:1px solid var(--line)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(460px,1fr));gap:18px}
@media (max-width:760px){.grid{grid-template-columns:1fr}}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:20px;scroll-margin-top:84px}
.card:target{border-color:var(--melon);box-shadow:0 0 0 3px rgba(232,69,47,.1)}
.card header{display:flex;align-items:center;gap:11px;margin-bottom:14px}
.logo{width:34px;height:34px;border-radius:10px;border:1px solid var(--line2);display:grid;place-items:center;flex:none}
.logo img,.logo svg{width:20px;height:20px;object-fit:contain}
.logo .mono{width:22px;height:22px;border-radius:6px;color:#fff;display:grid;place-items:center;
  font:750 9.5px/1 ui-sans-serif,system-ui;letter-spacing:.02em}
.logo .dot{width:8px;height:8px;border-radius:99px;background:var(--line)}
.card h3{margin:0;font-size:16px;font-weight:680;letter-spacing:-.015em}
.kind{margin-left:auto;font-size:10.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;
  color:var(--ink3);border:1px solid var(--line);border-radius:99px;padding:3px 9px}
.where{font-size:13px;color:var(--ink2);margin:0 0 12px;line-height:1.55}
.where span{display:inline-block;font-size:10.5px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;
  color:var(--ink3);margin-right:8px}
.code{position:relative;background:var(--code);border-radius:12px;overflow:hidden}
.code pre{margin:0;padding:34px 16px 15px;overflow-x:auto;font-family:var(--mono);font-size:12.3px;
  line-height:1.62;color:#EDE8DE}
.copy{position:absolute;top:8px;right:8px;border:1px solid #33302A;background:#1C1A16;color:#DCD5C7;
  font:650 10.5px/1 inherit;padding:5px 9px;border-radius:7px;cursor:pointer}
.copy:hover{background:#2A2620;color:#fff}
.note{font-size:12.5px;color:var(--ink3);margin:11px 0 0;line-height:1.55}
.src{font-size:11.5px;color:var(--ink3);margin:8px 0 0;font-family:var(--mono)}
.src span{color:var(--ink2)}
.other{margin:56px 0 0;padding:24px;border:1px solid var(--line);border-radius:16px;background:#fff}
.other h2{margin:0 0 6px;font-size:16px;letter-spacing:-.01em}
.other p{margin:0 0 16px;font-size:13.5px;color:var(--ink3)}
.other ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px 24px}
.other li{font-size:13.5px;color:var(--ink2);display:flex;flex-direction:column;gap:2px}
.other li b{font-weight:650;color:var(--ink);font-size:13.5px}
footer{border-top:1px solid var(--line);margin-top:64px;padding:26px 0 40px;font-size:12.5px;color:var(--ink3)}
</style></head><body>
<header class="top"><div class="wrap">
  <a class="brand" href="/">gas<b>Base</b></a>
  <nav class="top"><a href="/">Home</a><a href="/docs/">Docs</a><a href="/app/">Console</a></nav>
</div></header>

<main class="wrap">
  <h1>One endpoint.<br><em>19 agents</em>, each with its own config.</h1>
  <p class="lede">Every client reads a different file and calls the transport a different name.
     Put your project and key below — every snippet on this page fills itself in.</p>

  <div class="setup">
    <div><label for="base">Base URL</label><input id="base" spellcheck="false" placeholder="https://gasbase.pages.dev"></div>
    <div><label for="pj">Project</label><input id="pj" spellcheck="false" placeholder="p8f2c41ab90"></div>
    <div><label for="key">Service key</label><input id="key" spellcheck="false" placeholder="svc_…"></div>
  </div>

  <div class="rail">__RAIL__</div>

  __SECTIONS__

  <section class="other" style="margin-top:24px">
    <h2>WhatsApp AI agents</h2>
    <p>Consumer agents that run inside WhatsApp or their own app. They are not MCP clients, so there is
       no config file to paste — reach gasBase through the REST API from the agent's webhook or your middleware.</p>
    <ul>__WA__</ul>
  </section>

  <section class="other">
    <h2>Not MCP clients</h2>
    <p>These are often listed next to agents, but none of them speaks MCP — use the REST API instead of inventing a config.</p>
    <ul>__NOTCLIENTS__</ul>
  </section>
</main>
<footer><div class="wrap">gasBase · Drive-backed JSON + Apps Script · docs checked Dec 2026</div></footer>
<script>
const S = {
  base: localStorage.getItem('mb_base') || 'https://gasbase.pages.dev',
  pj:   localStorage.getItem('mb_pj')   || '',
  key:  localStorage.getItem('mb_key')  || '',
};
const fill = () => {
  const pj = S.pj || '<project>', key = S.key || '<service-key>';
  const url = S.base.replace(/\\/+$/, '') + '/mcp/' + pj;
  document.querySelectorAll('.code pre').forEach(pre => {
    if (!pre.dataset.raw) pre.dataset.raw = pre.textContent;
    pre.textContent = pre.dataset.raw.replace(/\\{\\{URL\\}\\}/g, url)
      .replace(/\\{\\{KEY\\}\\}/g, key).replace(/\\{\\{PROJECT\\}\\}/g, pj);
  });
};
['base','pj','key'].forEach(id => {
  const el = document.getElementById(id);
  el.value = S[id];
  el.addEventListener('input', () => { S[id] = el.value.trim(); localStorage.setItem('mb_' + id, S[id]); fill(); });
});
fill();
document.querySelectorAll('.copy').forEach(btn => btn.addEventListener('click', () => {
  const pre = document.getElementById(btn.dataset.t + '-c');
  const text = pre.textContent;
  const done = () => { btn.textContent = 'Copied'; setTimeout(() => btn.textContent = 'Copy', 1300); };
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, done); else done();
}));
</script>
</body></html>'''

PAGE = (PAGE.replace('__RAIL__', rail)
            .replace('__SECTIONS__', "\n".join(sections))
            .replace('__NOTCLIENTS__', not_clients).replace('__WA__', wa_list))
io.open('agents.html', 'w', encoding='utf-8').write(PAGE)
print('agents.html %d bytes · %d agents' % (len(PAGE), len(AGENTS)))
