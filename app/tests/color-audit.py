#!/usr/bin/env python3
"""Count hard-coded colours outside the token block.

The console was written dark-only, so colours were inlined where a token would
have done. That is what makes a light theme impossible: flipping --paper to
near-white leaves every inlined dark hex behind. This lists them and fails only
when the list GROWS, so the count can ratchet down instead of up.
"""
import json
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
FILES = [HERE.parent / 'App.html', HERE.parent / 'Ui.html']
BASELINE = HERE / 'color-baseline.json'
HEX = re.compile(r'#[0-9a-fA-F]{3,8}\b')


def scan(path):
    text = path.read_text()
    style = re.search(r'<style>(.*?)</style>', text, re.S)
    token_span = style.span() if style else (0, 0)
    found = {}
    for m in HEX.finditer(text):
        inside_tokens = token_span[0] <= m.start() < token_span[1]
        if inside_tokens:
            continue  # :root/.dark/.light are the tokens themselves
        colour = m.group(0).lower()
        found[colour] = found.get(colour, 0) + 1
    return found


def main():
    total = {}
    per_file = {}
    for f in FILES:
        got = scan(f)
        per_file[f.name] = got
        for k, v in got.items():
            total[k] = total.get(k, 0) + v

    for name, got in per_file.items():
        print('%-10s %3d distinct, %3d uses' % (name, len(got), sum(got.values())))
    print('%-10s %3d distinct, %3d uses' % ('TOTAL', len(total), sum(total.values())))
    top = sorted(total.items(), key=lambda kv: -kv[1])[:12]
    print('\ntop offenders:')
    for colour, n in top:
        print('  %-10s x%d' % (colour, n))

    if '--write' in sys.argv:
        BASELINE.write_text(json.dumps(total, indent=2, sort_keys=True) + '\n')
        print('\nbaseline written: %d colours' % len(total))
        return 0

    if not BASELINE.exists():
        print('\nno baseline yet; run with --write')
        return 1

    base = json.loads(BASELINE.read_text())
    new = {k: v for k, v in total.items() if k not in base}
    if new:
        # a new inline colour is the exact thing that makes a theme impossible
        print('\nNEW hard-coded colours (convert to a token or amend the baseline):')
        for colour, n in sorted(new.items()):
            print('  %-10s x%d' % (colour, n))
        return 1
    removed = len(base) - len(total)
    print('\nno new colours%s' % ('; %d fewer than baseline' % removed if removed else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
