#!/usr/bin/env python3
"""Deploy to the edge deployment with automatic rollback if the API stops returning JSON."""
import json, subprocess, sys, urllib.request
import deploy

EDGE = 'https://script.google.com/macros/s/%s/exec'

def probe(key):
    body = json.dumps({'action': 'health', 'project': 'p8d189d8262',
                       'payload': {'apikey': key}}).encode()
    r = urllib.request.Request(EDGE % e['GAS_EDGE_DEPLOYMENT_ID'], data=body,
        headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(r, timeout=180) as x:
            raw = x.read().decode()
        return raw.lstrip().startswith('{') and json.loads(raw).get('ok') is True, raw[:120]
    except Exception as ex:
        return False, 'ERR %s' % ex


e = deploy.env()
tok = deploy.token()
sid = e.get('GAS_SCRIPT_ID') or e.get('SCRIPT_ID')
dep = e['GAS_EDGE_DEPLOYMENT_ID']

st, cur = deploy.call('GET', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep), None, tok)
prev = cur.get('deploymentConfig', {}).get('versionNumber')
print('edge currently at v%s' % prev)

import drive_key
key = drive_key.service_key('p8d189d8262')

print('deploying…')
out = subprocess.run([sys.executable, 'deploy.py', '--edge'], capture_output=True, text=True)
print('\n'.join(out.stdout.strip().splitlines()[-4:]))
if out.returncode != 0:
    print('deploy failed:', out.stderr[-300:])
    sys.exit(1)

import time
ok, sample = probe(key)
for attempt in range(8):
    if ok: break
    print('  attempt %d failed: %s' % (attempt + 1, sample[:80]))
    time.sleep(20)
    ok, sample = probe(key)
print('probe ok=%s %s' % (ok, sample))
if ok:
    print('EDGE OK — keeping the new version')
    sys.exit(0)

print('probe failed — rolling back to v%s' % prev)
st, r = deploy.call('PUT', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep),
    {'deploymentConfig': {'scriptId': sid, 'versionNumber': prev,
                          'manifestFileName': 'appsscript', 'description': 'gasBase edge (owner-run)'}}, tok)
print('rollback', st, r.get('deploymentConfig', {}).get('versionNumber'))
ok2, s2 = probe(key)
print('after rollback ok=%s %s' % (ok2, s2))
sys.exit(0 if ok2 else 2)
