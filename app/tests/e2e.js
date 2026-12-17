#!/usr/bin/env node
/**
 * End-to-end check against a running melonBase console, driven through CDP.
 * No dependencies: Node 18+ ships fetch and WebSocket.
 *
 *   node tests/e2e.js --email a@b.c --password 'secret123' [--url ...] [--shots /tmp/shots]
 *
 * It signs in through the real form, walks every nav entry, and fails on any
 * console error, uncaught exception, failed request or visible error banner.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const URL_ = arg('url', 'https://melonbase.pages.dev/app/');
const EMAIL = arg('email', '');
const PASSWORD = arg('password', '');
const SHOTS = arg('shots', '');
const PORT = Number(arg('port', '9223'));
const WIDTH = Number(arg('width', '1440'));
const HEIGHT = Number(arg('height', '900'));
const CHROME = arg('chrome', 'chromium');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT,
    '--window-size=' + WIDTH + ',' + HEIGHT,
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  for (let i = 0; i < 60 && !ws; i++) {
    await sleep(250);
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch (e) { /* not up yet */ }
  }
  if (!ws) { proc.kill('SIGKILL'); throw new Error('chromium did not start'); }
  await new Promise((r) => (ws.onopen = r));

  let id = 0;
  const pending = new Map();
  const problems = [];
  const logs = [];

  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      problems.push('exception: ' + (d.exception && (d.exception.description || d.exception.value) || d.text));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      problems.push('console.error: ' + m.params.args.map((a) => a.value || a.description || a.type).join(' '));
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      problems.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
    }
    if (m.method === 'Network.responseReceived') {
      const r = m.params.response;
      if (r.status >= 400) problems.push('http ' + r.status + ': ' + r.url);
    }
  };

  const send = (method, params) => new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params: params || {} }));
  });

  const evaluate = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, awaitPromise: !!awaitPromise, returnByValue: true, userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error('eval: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    }
    return r.result.value;
  };

  const shot = async (name) => {
    if (!SHOTS) return;
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
  };

  const waitFor = async (expr, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expr).catch(() => false)) return true;
      await sleep(200);
    }
    throw new Error('timeout waiting for ' + (label || expr));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: WIDTH < 600,
  });

  await send('Page.navigate', { url: URL_ });
  await waitFor("!!document.querySelector('#root')", 20000, 'root');
  await sleep(1200);

  // a reused chromium profile keeps the previous session, which hides the login
  // form and makes the sign-in step time out; start from a clean session.
  if (EMAIL && await evaluate("!!localStorage.getItem('mb_token')").catch(() => false)) {
    await evaluate("localStorage.clear(); sessionStorage.clear(); true");
    await send('Page.navigate', { url: URL_ });
    await waitFor("!!document.querySelector('#root')", 20000, 'root');
    await sleep(1200);
  }

  const phase = await evaluate("document.body.innerText.replace(/\\s+/g,' ').slice(0,120)");
  console.log('landing text:', phase);

  if (EMAIL) {
    await waitFor("!!document.querySelector('form input[type=password]')", 25000, 'login form');
    const filled = await evaluate(`(() => {
      const set = (el, v) => {
        const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value');
        d.set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const inputs = Array.from(document.querySelectorAll('input'));
      const email = inputs.find(i => i.type === 'email') || inputs[0];
      const pass = inputs.find(i => i.type === 'password');
      if (!email || !pass) return 'no form: ' + inputs.length + ' inputs';
      set(email, ${JSON.stringify(EMAIL)});
      set(pass, ${JSON.stringify(PASSWORD)});
      return 'filled';
    })()`, false);
    console.log('login form:', filled);

    const clicked = await evaluate(`(() => {
      const form = document.querySelector('form');
      if (!form) return 'no form';
      form.requestSubmit();
      return 'submitted: ' + (form.elements.email && form.elements.email.value);
    })()`);
    console.log(clicked);

    try {
      await waitFor("!!document.querySelector('nav, [data-shell]') || /جداول|لوحة|مشروع/.test(document.body.innerText)", 25000, 'console shell');
      console.log('signed in');
    } catch (e) {
      console.log('SIGN-IN FAILED. body:', (await evaluate("document.body.innerText.replace(/\\s+/g,' ').slice(0,400)")));
      await shot('login-failed');
      problems.push('sign-in did not reach the console');
    }
  }

  try {
    await waitFor("document.querySelectorAll('button[title]').length > 3", 25000, 'sidebar');
  } catch (e) { problems.push('sidebar never rendered'); }
  await sleep(800);
  await shot('01-tables');

  // skip rail actions that end the session or flip the theme mid-run
  const SKIP = ['تسجيل الخروج', 'المظهر'];
  const nav = (await evaluate(`Array.from(document.querySelectorAll('button[title]')).map(b => b.title)`))
    .filter(t => !SKIP.includes(t));
  console.log('nav entries:', nav.join(' | '));

  for (let i = 0; i < nav.length; i++) {
    const title = nav[i];
    const ok = await evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('button[title]')).find(x => x.title === ${JSON.stringify(title)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!ok) continue;
    await sleep(1600);
    const text = await evaluate("document.body.innerText.replace(/\\s+/g,' ').slice(0, 160)");
    const banner = await evaluate("(() => { const d = document.getElementById('mb-err'); return d ? d.textContent : ''; })()");
    console.log('  [' + title + '] ' + text);
    if (banner) problems.push('error banner on ' + title + ': ' + banner);
    await shot(String(i + 2).padStart(2, '0') + '-' + title.replace(/[^\w\u0600-\u06FF-]+/g, '_').slice(0, 24));
  }

  const banner = await evaluate("(() => { const d = document.getElementById('mb-err'); return d ? d.textContent : ''; })()");
  if (banner) problems.push('error banner at end: ' + banner);

  console.log('\nproblems:', problems.length ? '\n - ' + problems.join('\n - ') : 'none');
  ws.close();
  proc.kill('SIGKILL');
  process.exit(problems.length ? 1 : 0);
}

main().catch((e) => { console.error('E2E ERROR:', e.message); process.exit(2); });
