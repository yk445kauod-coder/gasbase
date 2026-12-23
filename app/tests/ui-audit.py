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



# Layout was only measured on whichever screen loads first, so a screen that
# collapsed at phone width could ship green. Sweep every screen instead, and
# count a control whose edge passes the viewport as a failure: a button you
# cannot reach is a layout bug even when nothing overflows.
SCREEN_PROBE = """() => {
  const de = document.documentElement, vw = de.clientWidth;
  const clipped = [];
  document.querySelectorAll('button, input, select, textarea, a[href]').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    if (r.right > vw + 1) {
      const name = (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 22);
      clipped.push(name + '@' + Math.round(r.right));
    }
  });
  // A column with a hard-coded pixel width can squeeze the content to nothing
  // without overflowing anything, which is how the tables view broke on a
  // phone: a 210px sidebar on a 375px screen, and every check said "ok".
  const fat = [];
  if (vw < 768) {
    document.querySelectorAll('body *').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      // controls are content; a wide block is a layout decision
      if (/^(input|select|textarea|button|a|img)$/i.test(el.tagName)) return;
      const cls = String(el.className || '');
      const i = cls.indexOf('w-[');
      if (i < 0) return;
      const j = cls.indexOf('px]', i);
      if (j < 0) return;
      const fixed = parseInt(cls.slice(i + 3, j), 10);
      if (!(fixed > vw * 0.4)) return;
      fat.push(el.tagName.toLowerCase() + ' w-[' + fixed + 'px]');
    });
  }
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



# Layout was only measured on whichever screen loads first, so a screen that
# collapsed at phone width could ship green. Sweep every screen instead, and
# count a control whose edge passes the viewport as a failure: a button you
# cannot reach is a layout bug even when nothing overflows.
SCREEN_PROBE = """() => {
  const de = document.documentElement, vw = de.clientWidth;
  const clipped = [];
  document.querySelectorAll('button, input, select, textarea, a[href]').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    if (r.right > vw + 1) {
      const name = (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 22);
      clipped.push(name + '@' + Math.round(r.right));
    }
  });
  // A column with a hard-coded pixel width can squeeze the content to nothing
  // without overflowing anything, which is how the tables view broke on a
  // phone: a 210px sidebar on a 375px screen, and every check said "ok".
  const fat = [];
  if (vw < 768) {
    document.querySelectorAll('body *').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      // controls are content; a wide block is a layout decision
      if (/^(input|select|textarea|button|a|img)$/i.test(el.tagName)) return;
      const m = String(el.className || '').match(/(?:^|[\\s])w-[(\\d+)px]/);
      if (!m) return;
      const fixed = Number(m[1]);
      if (fixed > vw * 0.4) fat.push(el.tagName.toLowerCase() + ' w-[' + fixed + 'px]');
    });
  }
  return { vw: vw, scroll: de.scrollWidth, clipped: clipped.slice(0, 5), fat: fat.slice(0, 4) };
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


        print('\n== layout per screen ==')
        for w, h, label in [(375, 812, 'phone'), (1280, 800, 'laptop')]:
            page = browser.new_page(viewport={'width': w, 'height': h})
            page.goto(PAGE.as_uri())
            page.wait_for_timeout(2500)
            page.evaluate("document.getElementById('out') && document.getElementById('out').remove()")
            try:
                page.get_by_role('button', name='Skip').first.click(timeout=1500)
            except Exception:
                pass
            page.wait_for_timeout(400)
            bad = 0
            skipped = []
            for name in SCREENS:
                # Below md the nav collapses and most items are hidden, so a real
                # click times out. They are still in the DOM; fire the handler
                # directly, because what is being measured is the screen, not the nav.
                try:
                    page.evaluate("""(n) => {
                      const b = [...document.querySelectorAll('button')]
                        .find(x => (x.textContent || '').trim() === n);
                      if (!b) throw new Error('missing');
                      b.click();
                    }""", name)
                except Exception:
                    skipped.append(name)
                    continue
                page.wait_for_timeout(500)
                m = page.evaluate(SCREEN_PROBE)
                over = m['scroll'] - m['vw']
                if over > 0 or m['clipped'] or m.get('fat'):
                    bad += 1
                    print('  %-14s %-8s overflow=%d %s %s' % (name, label, over, m['clipped'], m.get('fat')))
            seen = len(SCREENS) - bad - len(skipped)
            # a screen nobody rendered is not a screen that fits
            print('  %-8s %d/%d verified, %d skipped%s'
                  % (label, seen - 0, len(SCREENS), len(skipped),
                     ' ' + ','.join(skipped) if skipped else ''))
            if bad or skipped:
                failures += 1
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
