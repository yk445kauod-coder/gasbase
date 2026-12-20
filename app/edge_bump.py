#!/usr/bin/env python3
"""Point the edge deployment at a target version, probing with retries and rolling back on failure."""
import json, sys, time, urllib.request
import deploy, drive_key

e = deploy.env(); tok = deploy.token()
sid = e.get('GAS_SCRIPT_ID') or e.get('SCRIPT_ID')
dep = e['GAS_EDGE_DEPLOYMENT_ID']
target = int(sys.argv[1]) if len(sys.argv) > 1 else 204
key = drive_key.service_key('p8d189d8262')


def probe():
    body = json.dumps({'action': 'health', 'project': 'p8d189d8262',
                       'payload': {'apikey': key}}).encode()
    r = urllib.request.Request(
        'https://script.google.com/macros/s/%s/exec' % dep, data=body,
        headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(r, timeout=180) as x:
            raw = x.read().decode()
        return raw.lstrip().startswith('{') and json.loads(raw).get('ok') is True, raw[:100]
    except Exception as ex:
        return False, 'ERR %s' % ex


def point(v):
    st, out = deploy.call('PUT',
        'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep),
        {'deploymentConfig': {'scriptId': sid, 'versionNumber': v,
                              'manifestFileName': 'appsscript',
                              'description': 'gasBase edge (owner-run)'}}, tok)
    return st, out.get('deploymentConfig', {}).get('versionNumber')


st, cur = deploy.call('GET', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep), None, tok)
prev = cur.get('deploymentConfig', {}).get('versionNumber')
print('edge at v%s -> target v%s' % (prev, target))

st, now = point(target)
print('PUT', st, 'now v%s' % now)

ok, sample = False, ''
for i in range(10):
    ok, sample = probe()
    if ok:
        break
    print('  probe %d: %s' % (i + 1, sample[:70]))
    time.sleep(20)

print('probe ok=%s %s' % (ok, sample))
if not ok:
    st, back = point(prev)
    print('ROLLBACK ->', st, 'v%s' % back)
    print('after rollback ok=%s' % probe()[0])
    sys.exit(1)
print('EDGE OK at v%s' % target)
