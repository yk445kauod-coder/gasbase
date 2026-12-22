#!/usr/bin/env python3
"""Audit the console harness in a real browser: layout overflow + accessibility.

Builds on app-harness.py. Two questions, two answers with numbers:
  - does anything push the page wider than the viewport?
  - does axe find anything a keyboard or screen-reader user would hit?

Needs Playwright and axe-core. Set AXE_PATH if axe.min.js is not in a default
location. Exits non-zero on a layout failure; accessibility findings are printed
as a list so they can be worked down over time.
"""
import os, pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
PAGE = HERE / 'app-harness.html'
CHROME = os.environ.get('CHROME_PATH', '/usr/bin/chromium')
LAUNCH = {'args': ['--no-sandbox']}
if pathlib.Path(CHROME).exists():
    LAUNCH['executable_path'] = CHROME
AXE_CANDIDATES = [
    os.environ.get('AXE_PATH', ''),
    '/workspace/.tools/node_modules/axe-core/axe.min.js',
    str(HERE.parent.parent / 'node_modules/axe-core/axe.min.js'),
]
AXE = next((p for p in AXE_CANDIDATES if p and pathlib.Path(p).exists()), None)

SCREENS = ['Projects', 'Table editor', 'SQL', 'Queries', 'Storage', 'Users',
           'Deploy', 'Google services', 'Agents', 'API', 'Profile', 'Settings']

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

RUN_AXE = """async () => {
  const r = await axe.run(document.body, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
  });
  return r.violations.map(v => ({
    id: v.id, impact: v.impact, n: v.nodes.length,
    help: v.help,
    sample: (v.nodes[0] && v.nodes[0].html || '').slice(0, 90)
  }));
}"""


def main():
    if not PAGE.exists():
        sys.exit('run app-harness.py first')
    failures = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**LAUNCH)

        print('== layout ==')
        for w, h, label in VIEWPORTS:
            page = browser.new_page(viewport={'width': w, 'height': h})
            page.goto(PAGE.as_uri())
            page.wait_for_timeout(2500)
            m = page.evaluate(MEASURE)
            over = m['scroll'] - m['vw']
            print('%-12s %4dx%-4d  scroll=%-5d %s'
                  % (label, w, h, m['scroll'], 'ok' if over <= 0 else 'OVERFLOW %dpx' % over))
            for b in m['bad']:
                print('             ', b)
            if over > 0:
                failures += 1
                page.screenshot(path=str(HERE / ('overflow-%d.png' % w)), full_page=True)
            page.close()

        print('\n== accessibility (axe, wcag2a/wcag2aa) ==')
        if not AXE:
            print('skipped: axe.min.js not found (set AXE_PATH)')
        else:
            page = browser.new_page(viewport={'width': 1280, 'height': 800})
            page.goto(PAGE.as_uri())
            page.wait_for_timeout(2500)
            page.add_script_tag(path=AXE)
            found = page.evaluate(RUN_AXE)
            if not found:
                print('clean')
            for v in found:
                print('%-28s %-8s x%-3d %s' % (v['id'], v['impact'], v['n'], v['help']))
                print('    ', v['sample'])
            failures += len(found)
            print('\n%d violation type(s)' % len(found))
            page.close()

        print('\n== screens (axe, after dismissing the tour) ==')
        if AXE:
            page = browser.new_page(viewport={'width': 1280, 'height': 800})
            page.goto(PAGE.as_uri())
            page.wait_for_timeout(2500)
            page.evaluate("document.getElementById('out') && document.getElementById('out').remove()")
            try:
                page.get_by_role('button', name='Skip').first.click(timeout=1500)
            except Exception:
                pass
            page.add_script_tag(path=AXE)
            bad = 0
            for screen in SCREENS:
                page.locator('nav button.gb-nav-item', has_text=screen).first.click(timeout=5000)
                page.wait_for_timeout(800)
                found = page.evaluate(RUN_AXE)
                if found:
                    bad += 1
                print('%-16s %s' % (screen, ', '.join(v['id'] for v in found) if found else 'clean'))
            failures += bad
            print('%d/%d screens clean' % (len(SCREENS) - bad, len(SCREENS)))
            page.close()

        browser.close()

    print('\n%d/%d viewports clean' % (len(VIEWPORTS) - failures, len(VIEWPORTS)))
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
