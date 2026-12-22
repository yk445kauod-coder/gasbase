#!/usr/bin/env python3
"""Accessibility sweep over every page of the marketing site.

Serves site/ locally and runs axe (wcag2a/wcag2aa) against each real page.
Exits 1 on any violation, so CI can gate on it.

axe parks contrast it cannot resolve -- text over a gradient or an image -- in
`incomplete` rather than `violations`. Those are reported separately and do not
fail the run, but they are the ones worth checking by hand.

Needs Playwright and axe-core. Set AXE_PATH / CHROME_PATH to override the lookup.
"""
import functools, http.server, os, pathlib, socketserver, sys, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent / 'site'
CHROME = os.environ.get('CHROME_PATH', '/usr/bin/chromium')
LAUNCH = {'args': ['--no-sandbox']}
if pathlib.Path(CHROME).exists():
    LAUNCH['executable_path'] = CHROME

AXE = next((p for p in (os.environ.get('AXE_PATH', ''),
                        '/workspace/.tools/node_modules/axe-core/axe.min.js',
                        str(ROOT.parent / 'node_modules/axe-core/axe.min.js'))
            if p and pathlib.Path(p).exists()), None)

PAGES = ['', 'agents/', 'ar/', 'brand/', 'docs/', 'en/', 'go/', 'privacy/',
         'start/', 'terms/', 'app/', 'preview/']

RUN = """async () => {
  const r = await axe.run(document.body, {runOnly:{type:'tag',values:['wcag2a','wcag2aa']}});
  return {
    violations: r.violations.map(v => v.id + 'x' + v.nodes.length),
    incomplete: r.incomplete.filter(v => v.id === 'color-contrast')
                  .map(v => 'contrast?x' + v.nodes.length)
  };
}"""


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


def is_redirect(path):
    page = ROOT / path / 'index.html'
    return page.exists() and 'http-equiv="refresh"' in page.read_text()


def main():
    if not AXE:
        sys.exit('axe.min.js not found - set AXE_PATH')
    httpd, port = serve()
    bad = unsure_total = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**LAUNCH)
        page = browser.new_page(viewport={'width': 1280, 'height': 900})
        for path in PAGES:
            if is_redirect(path):
                print('%-12s redirect (nothing to audit)' % path)
                continue
            try:
                page.goto('http://127.0.0.1:%d/%s' % (port, path), wait_until='load')
                page.wait_for_timeout(1200)
                page.add_script_tag(path=AXE)
                res = page.evaluate(RUN)
            except Exception as e:
                res = {'violations': ['ERROR ' + str(e).split('\n')[0][:60]], 'incomplete': []}
            found, unsure = res['violations'], res['incomplete']
            if found:
                bad += 1
            unsure_total += sum(int(x.rsplit('x', 1)[1]) for x in unsure)
            print('%-12s %s' % (path or '/', ', '.join(found + unsure) or 'clean'))
        browser.close()
    httpd.shutdown()
    print('\n%d/%d pages clean' % (len(PAGES) - bad, len(PAGES)))
    if unsure_total:
        print('%d contrast checks axe could not resolve - review by hand' % unsure_total)
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
