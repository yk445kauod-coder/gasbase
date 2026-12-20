#!/usr/bin/env python3
"""Repeatable gasBase benchmark. Writes test/bench-results.json.

Every step is retried on the Drive quota message so a throttled run still
produces comparable numbers instead of a partial table.
"""
import json, os, statistics, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import drive_key  # noqa: E402

PID = 'p8d189d8262'
K = drive_key.service_key(PID)
API = 'https://gasbase.pages.dev/api'
TABLE = 'h'


def call(action, payload, tries=4):
    for attempt in range(tries):
        req = urllib.request.Request(
            API,
            data=json.dumps({'action': action, 'project': PID,
                             'payload': dict(payload, apikey=K)}).encode(),
            headers={'Content-Type': 'application/json', 'User-Agent': 'gasbase-bench/1'})
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=250) as r:
                raw = r.read().decode()
            ms = (time.time() - t0) * 1000
            out = json.loads(raw) if raw.strip().startswith('{') else {'ok': False}
        except urllib.error.HTTPError as e:
            ms = (time.time() - t0) * 1000
            body = e.read().decode()
            out = {'ok': False, 'error': body[:120]}
        if out.get('ok') is False and 'temporary Google limit' in str(out) and attempt < tries - 1:
            time.sleep(8 + attempt * 6)
            continue
        return ms, out
    return ms, out


results = []


def step(name, action, payload, reps=1):
    times = []
    out = {}
    for _ in range(reps):
        ms, out = call(action, payload)
        times.append(ms)
    row = {'step': name, 'action': action, 'runs': reps,
           'median_ms': round(statistics.median(times)),
           'min_ms': round(min(times)), 'max_ms': round(max(times)),
           'ok': out.get('ok') is not False}
    results.append(row)
    print('%-22s median %7.0f ms   min %7.0f   max %7.0f   %s'
          % (name, row['median_ms'], row['min_ms'], row['max_ms'],
             '' if row['ok'] else 'FAILED'))
    return out


print('gasBase benchmark')
print('project %s  table %s' % (PID, TABLE))
step('read cold', 'rows', {'table': TABLE, 'limit': 1})
step('read warm', 'rows', {'table': TABLE, 'limit': 1}, reps=3)
step('read page 50', 'rows', {'table': TABLE, 'limit': 50, 'offset': 100})
step('insert 10', 'rowInsert', {'table': TABLE,
                               'rows': [{'u': 'bench-%d-%d' % (int(time.time()), i)} for i in range(10)]})
step('list tables', 'tables', {})
step('list users', 'users', {})

out = step('compact', 'tableCompact', {'table': TABLE})
if out.get('ok'):
    print('  compact ->', json.dumps(out.get('data'))[:100])

path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bench-results.json')
with open(path, 'w') as fh:
    json.dump({'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
               'project': PID, 'results': results}, fh, indent=2)
print('written', path)
