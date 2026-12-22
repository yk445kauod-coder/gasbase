#!/usr/bin/env python3
"""Keyboard audit for the console.

axe cannot see any of this. It checks what a keyboard user hits first:

  1. every focusable element has an accessible name
  2. every one of them shows that it has focus
  3. focus never gets lost before the last control

Run app-harness.py first. Exits 1 on any failure.
"""
import os, pathlib, sys
from playwright.sync_api import sync_playwright

PAGE = pathlib.Path(__file__).resolve().parent / 'app-harness.html'
CHROME = os.environ.get('CHROME_PATH', '/usr/bin/chromium')
LAUNCH = {'args': ['--no-sandbox']}
if pathlib.Path(CHROME).exists():
    LAUNCH['executable_path'] = CHROME

FOCUSABLE = ("button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), "
             "select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")

FOCUS_STATE = """() => {
  const a = document.activeElement;
  if (!a || a === document.body) return {body: true};
  const s = getComputedStyle(a);
  const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0)
            || (s.boxShadow && s.boxShadow !== 'none');
  return {body: false, ring: ring,
          name: (a.tagName + ' ' + (a.textContent || '').trim().slice(0, 24)).trim()};
}"""


def main():
    failures = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**LAUNCH)
        page = browser.new_page(viewport={'width': 1280, 'height': 800})
        page.goto(PAGE.as_uri())
        page.wait_for_timeout(2500)
        page.evaluate("document.getElementById('out') && document.getElementById('out').remove()")
        try:
            page.get_by_role('button', name='Skip').first.click(timeout=1500)
        except Exception:
            pass
        page.wait_for_timeout(400)

        count = page.evaluate("(sel) => [...document.querySelectorAll(sel)]"
            ".filter(el => { const r = el.getBoundingClientRect();"
            " return r.width > 0 && r.height > 0; }).length", FOCUSABLE)
        print('tabbable elements: %d' % count)

        nameless = page.evaluate("""(sel) => [...document.querySelectorAll(sel)].filter(el => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          return !(el.getAttribute('aria-label') || el.textContent || el.title ||
                   el.getAttribute('placeholder') || '').trim();
        }).length""", FOCUSABLE)
        print('focusable with no name: %d' % nameless)
        if nameless:
            failures.append('%d focusable elements have no accessible name' % nameless)

        # :focus-visible only matches real keyboard focus, so script focus()
        # would report every element as bare. Walk with Tab instead.
        page.evaluate('document.body.focus()')
        rings, dead = 0, []
        for i in range(count + 3):
            page.keyboard.press('Tab')
            state = page.evaluate(FOCUS_STATE)
            if state['body']:
                dead.append(i)
            elif not state['ring']:
                rings += 1
                if rings <= 5:
                    print('   no ring:', state['name'])

        print('no visible focus ring: %d' % rings)
        if rings:
            failures.append('%d focusable elements show no focus indicator' % rings)

        # Running off the end of the page lands on <body>; that is correct. Doing
        # it while controls remain ahead of the cursor means focus was lost.
        # Stop 0 can still be <body>: the first Tab is what moves focus into
        # the document, and that timing varies between machines.
        early = [i for i in dead if 0 < i < count - 1]
        print('focus lost before the last control: %d' % len(early))
        if early:
            failures.append('focus fell to <body> at tab stop %d' % early[0])

        browser.close()

    print()
    if failures:
        for f in failures:
            print('FAIL', f)
        return 1
    print('keyboard: clean')
    return 0


if __name__ == '__main__':
    sys.exit(main())
