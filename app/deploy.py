#!/usr/bin/env python3
"""Push gasBase sources to Apps Script and redeploy the web app."""
import json
import sys, os, time, subprocess, urllib.request, urllib.parse, urllib.error

D = os.path.dirname(os.path.abspath(__file__))


def secrets_dir():
    """Find .secrets for this checkout.

    The path used to be hardcoded to one machine, so a fresh clone failed with a
    FileNotFoundError pointing at a directory the user never had. Order: the
    GASBASE_SECRETS override, then .secrets beside the repo, then the legacy
    location.
    """
    cands = []
    if os.environ.get('GASBASE_SECRETS'):
        cands.append(os.environ['GASBASE_SECRETS'])
    cands.append(os.path.join(os.path.dirname(D), '.secrets'))
    cands.append('/workspace/.secrets')
    for c in cands:
        if os.path.isdir(c):
            return c
    return cands[0] if os.environ.get('GASBASE_SECRETS') else cands[1]


SECRETS = secrets_dir()
ENV = os.path.join(SECRETS, 'gasbase.env')
TOK = os.path.join(SECRETS, 'gas_token.json')

# every .gs in the folder ships; a file left out here would be deleted from the
# project by the full-content PUT below and break the deployed app.
JS = [(p[:-3], p) for p in sorted(
    f for f in os.listdir(D) if f.endswith('.gs')
)]
HTML = [('Ui', 'Ui.html'), ('App', 'App.html')]


def env():
    out = {}
    for line in open(ENV):
        if '=' in line and not line.startswith('#'):
            k, v = line.strip().split('=', 1)
            out[k] = v
    return out


def save(env_map):
    lines = ['# gasBase credentials — private (chmod 600)']
    lines += ['%s=%s' % (k, v) for k, v in env_map.items()]
    open(ENV, 'w').write('\n'.join(lines) + '\n')
    os.chmod(ENV, 0o600)


def token():
    e = env()
    d = json.load(open(TOK))
    t = d['tokens']
    if t['expires_at'] / 1000 - time.time() < 300 and t.get('refresh_token'):
        body = urllib.parse.urlencode({
            'grant_type': 'refresh_token', 'refresh_token': t['refresh_token'],
            'client_id': e['GOOGLE_CLIENT_ID'], 'client_secret': e['GOOGLE_CLIENT_SECRET'],
        }).encode()
        with urllib.request.urlopen('https://oauth2.googleapis.com/token', body, timeout=30) as r:
            new = json.load(r)
        t['access_token'] = new['access_token']
        t['expires_at'] = int(time.time() * 1000) + int(new.get('expires_in', 3600)) * 1000
        d['tokens'] = t
        json.dump(d, open(TOK, 'w'), indent=2)
        e['GOOGLE_ACCESS_TOKEN'] = t['access_token']
        e['GOOGLE_TOKEN_EXPIRES_AT'] = str(t['expires_at'])
        save(e)
        print('token refreshed')
    return t['access_token']


def call(method, url, body, tok):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as ex:
        raw = ex.read().decode()
        try:
            return ex.code, json.loads(raw)
        except Exception:
            return ex.code, {'raw': raw[:300]}


def content_hash(files):
    """Fingerprint of what we are about to push. Apps Script caps a project at
    200 versions, so an unchanged push must not burn one."""
    import hashlib
    h = hashlib.sha256()
    for f in files:
        h.update(f['name'].encode())
        h.update(b'\0')
        h.update(f['source'].encode())
    return h.hexdigest()[:32]


def main():
    e = env()
    tok = token()
    sid, dep = e['GAS_SCRIPT_ID'], e['GAS_DEPLOYMENT_ID']
    def build_files(execute_as=None):
        manifest = open(os.path.join(D, 'appsscript.json')).read()
        if execute_as:
            m = json.loads(manifest)
            m['webapp'] = {'executeAs': execute_as, 'access': 'ANYONE_ANONYMOUS'}
            manifest = json.dumps(m, indent=2)
        out = [{'name': 'appsscript', 'type': 'JSON', 'source': manifest}]
        for name, path in JS:
            out.append({'name': name, 'type': 'SERVER_JS', 'source': open(os.path.join(D, path)).read()})
        for name, path in HTML:
            out.append({'name': name, 'type': 'HTML', 'source': open(os.path.join(D, path)).read()})
        return out

    def push(execute_as=None):
        files = build_files(execute_as)
        st, res = call('PUT', 'https://script.googleapis.com/v1/projects/%s/content' % sid,
                       {'files': files}, tok)
        print('PUSH', st, len(res.get('files', [])) if st == 200 else str(res)[:300])
        return st == 200, files

    def deployed_version(dep_id):
        st, d = call('GET', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep_id), None, tok)
        return d.get('deploymentConfig', {}).get('versionNumber') if st == 200 else None

    def prune_versions(keep=5):
        """Apps Script caps a project at 200 versions and then every create
        fails with RESOURCE_EXHAUSTED. Keep the newest few and delete the rest,
        never touching a version an existing deployment still points at."""
        st, res = call('GET', 'https://script.googleapis.com/v1/projects/%s/versions' % sid, None, tok)
        if st != 200:
            return
        nums = sorted(v['versionNumber'] for v in res.get('versions', []))
        st2, ds = call('GET', 'https://script.googleapis.com/v1/projects/%s/deployments' % sid, None, tok)
        pinned = set()
        if st2 == 200:
            for d in ds.get('deployments', []):
                n = d.get('deploymentConfig', {}).get('versionNumber')
                if n:
                    pinned.add(n)
        victims = [n for n in nums[:-keep] if n not in pinned]
        gone = 0
        for n in victims:
            st3, _ = call('DELETE', 'https://script.googleapis.com/v1/projects/%s/versions/%s' % (sid, n), None, tok)
            if st3 in (200, 204):
                gone += 1
        if gone:
            print('PRUNE removed', gone, 'old versions, kept the newest', keep)

    def version_headroom():
        """Apps Script refuses to create version 201 and the API cannot delete
        versions, so the only way out is manual. Warn while there is still time."""
        total, page = 0, None
        while True:
            url = 'https://script.googleapis.com/v1/projects/%s/versions?pageSize=100' % sid
            if page:
                url += '&pageToken=' + page
            st, res = call('GET', url, None, tok)
            if st != 200:
                return
            total += len(res.get('versions', []))
            page = res.get('nextPageToken')
            if not page:
                break
        if total >= 180:
            print(('WARNING %d/200 versions used. At 200 the project stops '
                   'accepting new versions and the API cannot delete them - '
                   'clear some in the editor project history first.') % total)

    def version():
        st, ver = call('POST', 'https://script.googleapis.com/v1/projects/%s/versions' % sid,
                       {'description': 'gasBase ' + time.strftime('%Y-%m-%d %H:%M')}, tok)
        if st == 429:
            # Apps Script caps a project at 200 versions. There is no delete
            # method in the API (DELETE on a version 404s), so this cannot be
            # cleared from here: delete old versions in the editor's project
            # history, or deploy to a fresh project.
            raise SystemExit('VERSION 429 — this project is at the 200-version cap. '
                             'The API cannot delete versions. Open the script editor, '
                             'project history, delete the oldest versions, then deploy again.')
        print('VERSION', st, ver.get('versionNumber'))
        return ver.get('versionNumber')
    # fail fast: the same sources run in Node against an in-memory Drive
    smoke = subprocess.run(['node', os.path.join(D, 'test', 'smoke.js')],
                           capture_output=True, text=True)
    print(smoke.stdout.strip())
    if smoke.returncode != 0:
        print('SMOKE FAILED — not deploying')
        raise SystemExit(1)

    # the console is one inline script: a syntax error blanks the whole UI
    import re as _re, tempfile as _tf
    html = open(os.path.join(D, 'App.html'), encoding='utf-8').read()
    for block in _re.findall(r'<script[^>]*>(.*?)</script>', html, _re.S):
        if not block.strip():
            continue
        tmp = _tf.NamedTemporaryFile('w', suffix='.js', delete=False, encoding='utf-8')
        tmp.write(block); tmp.close()
        chk = subprocess.run(['node', '--check', tmp.name], capture_output=True, text=True)
        os.unlink(tmp.name)
        if chk.returncode:
            print('APP.HTML SYNTAX ERROR:', chk.stderr[:400])
            raise SystemExit(1)

    edge_id = e.get('GAS_EDGE_DEPLOYMENT_ID')
    if '--edge-only' in sys.argv:
        # The public worker calls a deployment that must run as the owner. Pushing
        # the manifest that says so, cutting a version, updating only that
        # deployment, then restoring the console manifest keeps the two apart.
        h = content_hash(build_files('USER_DEPLOYING'))
        if e.get('LAST_EDGE_HASH') == h and str(deployed_version(edge_id)) == str(e.get('LAST_EDGE_VERSION')):
            print('EDGE skipped — unchanged since v%s' % e.get('LAST_EDGE_VERSION'))
            return
        ok, _ = push('USER_DEPLOYING')
        if not ok:
            raise SystemExit(1)
        version_headroom()
        vnum = version()
        st4, out4 = call('PUT', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, edge_id),
                         {'deploymentConfig': {'scriptId': sid, 'versionNumber': vnum,
                                               'manifestFileName': 'appsscript',
                                               'description': 'gasBase edge (owner-run)'}}, tok)
        print('EDGE', st4, out4.get('deploymentConfig', {}).get('versionNumber'))
        e['LAST_EDGE_HASH'], e['LAST_EDGE_VERSION'] = h, str(vnum)
        save(e)
        push()
        return

    h = content_hash(build_files())
    if e.get('LAST_HASH') == h and str(deployed_version(dep)) == str(e.get('LAST_VERSION')):
        print('VERSION skipped — unchanged since v%s (no new version burned)' % e.get('LAST_VERSION'))
        return
    ok, _ = push()
    if not ok:
        raise SystemExit(1)
    version_headroom()
    vnum = version()
    st3, out = call('PUT', 'https://script.googleapis.com/v1/projects/%s/deployments/%s' % (sid, dep),
                    {'deploymentConfig': {'scriptId': sid, 'versionNumber': vnum,
                                          'manifestFileName': 'appsscript', 'description': 'gasBase'}}, tok)
    print('DEPLOY', st3, out.get('deploymentConfig', {}).get('versionNumber'))
    e['LAST_HASH'], e['LAST_VERSION'] = h, str(vnum)
    save(e)

    # Updating a deployment through the API re-applies the manifest webapp block,
    # which resets a UI-managed "execute as owner" deployment. Only touch the edge
    # on purpose: python3 deploy.py --edge



if __name__ == '__main__':
    main()
