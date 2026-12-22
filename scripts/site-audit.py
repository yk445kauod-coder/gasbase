#!/usr/bin/env python3
"""Accessibility sweep over every page of the marketing site.

Serves site/ locally and runs axe (wcag2a/wcag2aa) against each real page.
Needs Playwright and axe-core; set AXE_PATH if axe.min.js lives elsewhere.
"""
import functools, http.server, os, pathlib, socketserver, sys, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent / 'site'
CHROME = os.environ.get('CHROME_PATH', '/usr/bin/chromium')
AXE = next((p for p in (os.environ.get('AXE_PATH', ''),
                        '/workspace/.tools/node_modules/axe-core/axe.min.js',
                        str(ROOT.parent / 'node_modules/axe-core/axe.min.js'))
            if p and pathlib.Path(p).exists()), None)

PAGES = ['', 'agents/', 'ar/', 'brand/', 'docs/', 'en/', 'go/', 'privacy/',
         'start/', 'terms/', 'app/', 'preview/']

RUN = """async () => {
  const r = await axe.run(document.body, {runOnly:{type:'tag',values:['wcag2a','wcag2aa']}});
  return r.violations.map(v => v.id + 'x' + v.nodes.length);
}"""


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    httpd = socketserver.TCPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


def main():
    if not AXE:
        sys.exit('axe.min.js not found - set AXE_PATH')
    httpd, port = serve()
    bad = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1280, 'height': 900})
        for path in PAGES:
            if (ROOT / path / 'index.html').exists() and \
                    'http-equiv="refresh"' in (ROOT / path / 'index.html').read_text():
                print('%-12s redirect (nothing to audit)' % path)
                continue
            try:
                page.goto('http://127.0.0.1:%d/%s' % (port, path), wait_until='load')
                page.wait_for_timeout(1200)
                page.add_script_tag(path=AXE)
                found = page.evaluate(RUN)
            except Exception as e:
                found = ['ERROR ' + str(e).split(chr(10))[0][:50]]
            if found:
                bad += 1
            print('%-12s %s' % (path or '/', ', '.join(found) if found else 'clean'))
        browser.close()
    httpd.shutdown()
    print('\n%d/%d pages clean' % (len(PAGES) - bad, len(PAGES)))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
