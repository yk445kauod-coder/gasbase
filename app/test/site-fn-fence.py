#!/usr/bin/env python3
"""Site functions must run user code, but never with reach into Drive, the
project index or the storage helpers. Publishes four functions and asserts
that only the harmless one returns 200."""
import json, os, sys, urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import deploy, drive_key

E = deploy.env()
URL = 'https://script.google.com/macros/s/%s/exec' % E['GAS_EDGE_DEPLOYMENT_ID']
PROJECT = os.environ.get('GAS_PROJECT', 'p8d189d8262')
KEY = drive_key.service_key(PROJECT)
results = []


def api(action, payload=None):
    body = json.dumps({'action': action, 'project': PROJECT,
                       'payload': dict(payload or {}, apikey=KEY)}).encode()
    req = urllib.request.Request(URL, data=body,
                                 headers={'Content-Type': 'application/json',
                                          'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode())


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('  PASS  ' if ok else '  FAIL  ') + name + ('  ' + detail if detail and not ok else ''))


CASES = [
    ('fence-ok', "return { echo: req.body.msg };", 200),
    ('fence-drive', "return { name: DriveApp.getRootFolder().getName() };", 500),
    ('fence-this', "return { name: this.DriveApp.getRootFolder().getName() };", 500),
    ('fence-helper', "return { n: readJson_(req.body.f).length };", 500),
    ('fence-props', "return { v: PropertiesService.getScriptProperties().getKeys().length };", 500),
]

for name, code, _ in CASES:
    api('siteFnPut', {'name': name, 'code': code})

for name, _, want in CASES:
    out = api('siteFnRun', {'name': name, 'req': {'body': {'msg': 'hi', 'f': 'projects.json'}}})
    status = (out.get('data') or {}).get('status')
    check('%s -> %d' % (name, want), status == want, 'got %s' % status)

bad = [n for n, ok, _ in results if not ok]
print('\n%d checks · %d passed · %d failed' % (len(results), len(results) - len(bad), len(bad)))
sys.exit(1 if bad else 0)
