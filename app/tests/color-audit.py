#!/usr/bin/env python3
"""Split hard-coded colours into layout decisions and brand identities.

The console was written dark-only, so colours were inlined where a token would
have done. That is what blocks a light theme: flipping --paper to near-white
leaves every inlined dark hex behind.

Not every literal colour is that problem. An SVG fill, a third-party brand
colour or the HTML we generate for a customer is an identity -- tokenising it
would repaint someone else's logo. Only a colour applied through a utility
class is a theme assumption, and only those are ratcheted.
"""
import json
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
FILES = [HERE.parent / 'App.html', HERE.parent / 'Ui.html']
BASELINE = HERE / 'color-baseline.json'
HEX = re.compile(r'#[0-9a-fA-F]{3,8}\b')
UTILITY = re.compile(r'(?:text|bg|border|ring|from|via|to|fill|stroke|shadow|divide|outline)-\[$')


def scan(path):
    text = path.read_text()
    style = re.search(r'<style>(.*?)</style>', text, re.S)
    token_span = style.span() if style else (0, 0)
    found = {'theme': {}, 'identity': {}}
    for m in HEX.finditer(text):
        if token_span[0] <= m.start() < token_span[1]:
            continue  # :root/.dark hold the tokens themselves
        colour = m.group(0).lower()
        before = text[max(0, m.start() - 24):m.start()]
        key = 'theme' if UTILITY.search(before) else 'identity'
        found[key][colour] = found[key].get(colour, 0) + 1
    return found


def main():
    totals = {'theme': {}, 'identity': {}}
    for f in FILES:
        got = scan(f)
        for kind in totals:
            for colour, n in got[kind].items():
                totals[kind][colour] = totals[kind].get(colour, 0) + n

    theme, identity = totals['theme'], totals['identity']
    print('theme      %3d distinct, %3d uses   (blocks a light theme)'
          % (len(theme), sum(theme.values())))
    print('identity   %3d distinct, %3d uses   (logos, brands, generated HTML)'
          % (len(identity), sum(identity.values())))
    print('\ntop theme offenders:')
    for colour, n in sorted(theme.items(), key=lambda kv: -kv[1])[:10]:
        print('  %-10s x%d' % (colour, n))

    if '--write' in sys.argv:
        BASELINE.write_text(json.dumps(totals, indent=2, sort_keys=True) + '\n')
        print('\nbaseline written: %d theme, %d identity'
              % (len(theme), len(identity)))
        return 0

    if not BASELINE.exists():
        print('\nno baseline yet; run with --write')
        return 1

    base = json.loads(BASELINE.read_text())
    # Both groups are gated: the split says what to fix first, it does not
    # excuse the rest. A new literal colour anywhere is a new untokenised spot.
    bad = 0
    for kind in ('theme', 'identity'):
        allowed = base.get(kind, {})
        new = sorted(k for k in totals[kind] if k not in allowed)
        if new:
            bad += 1
            print('\nNEW %s colours (use a token, or amend the baseline deliberately):'
                  % kind)
            for colour in new:
                print('  %-10s x%d' % (colour, totals[kind][colour]))
    if bad:
        return 1
    dropped = (len(base.get('theme', {})) - len(theme)
               + len(base.get('identity', {})) - len(identity))
    print('\nno new colours%s'
          % ('; %d fewer than baseline' % dropped if dropped else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
