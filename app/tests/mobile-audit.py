#!/usr/bin/env python3
"""Render the console harness at real device widths and report layout overflow.

Builds on app-harness.py: same mocked backend, but the page is laid out in a
real browser instead of a detached div, so "does the phone layout break" becomes
a number instead of an opinion.
"""
import pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
PAGE = HERE / 'app-harness.html'
CHROME = '/usr/bin/chromium'

VIEWPORTS = [
    (375, 812, 'phone'),
    (414, 896, 'phone-large'),
    (768, 1024, 'tablet'),
    (1280, 800, 'laptop'),
]

MEASURE = """() => {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const bad = [];
  document.querySelectorAll('body *').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width > vw + 1 && r.height > 1) {
      bad.push(el.tagName.toLowerCase() + '.' +
               String(el.className || '').split(' ').slice(0, 2).join('.') +
               '=' + Math.round(r.width));
    }
  });
  return { vw: vw, scroll: de.scrollWidth, bad: bad.slice(0, 6) };
}"""


def main():
    if not PAGE.exists():
        sys.exit('run app-harness.py first')
    failures = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        for w, h, label in VIEWPORTS:
            page = browser.new_page(viewport={'width': w, 'height': h})
            page.goto(PAGE.as_uri())
            page.wait_for_timeout(3000)
            m = page.evaluate(MEASURE)
            over = m['scroll'] - m['vw']
            status = 'ok' if over <= 0 else 'OVERFLOW %dpx' % over
            print('%-12s %4dx%-4d  scroll=%-5d %s' % (label, w, h, m['scroll'], status))
            for b in m['bad']:
                print('             ', b)
            if over > 0:
                failures += 1
                page.screenshot(path=str(HERE / ('overflow-%d.png' % w)), full_page=True)
            page.close()
        browser.close()
    print('\n%d/%d viewports clean' % (len(VIEWPORTS) - failures, len(VIEWPORTS)))
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
