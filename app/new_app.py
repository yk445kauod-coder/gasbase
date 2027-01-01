#!/usr/bin/env python3
"""Create a brand-new Apps Script project from this folder and deploy it as a web app.

deploy.py updates the project it already knows about. This script is the other
half: it starts from nothing, pushes the same sources, makes a version, and
creates the deployment that hands back the /exec URL.

    python3 app/new_app.py --title "gasBase egytronic" --dry-run
    python3 app/new_app.py --title "gasBase egytronic"
    python3 app/new_app.py --title "gasBase egytronic" --adopt

Credentials are the same two files deploy.py reads (.secrets/gasbase.env with
GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, and .secrets/gas_token.json). The
account behind the token needs the script.projects and script.deployments scopes;
a token minted for clasp usually has them, a Drive-only token does not and the
first call answers 403 with the scope name.
"""
import json
import os
import sys

import deploy

API = 'https://script.googleapis.com/v1'


def arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv) and not sys.argv[i + 1].startswith('--'):
            return sys.argv[i + 1]
    return default


def files(execute_as=None, access=None):
    """Every .gs, both HTML files and the manifest — the same set deploy.py pushes."""
    manifest = json.loads(open(os.path.join(deploy.D, 'appsscript.json')).read())
    if execute_as:
        manifest.setdefault('webapp', {})['executeAs'] = execute_as
    if access:
        manifest.setdefault('webapp', {})['access'] = access
    out = [{'name': 'appsscript', 'type': 'JSON', 'source': json.dumps(manifest, indent=2)}]
    for name, path in deploy.JS:
        out.append({'name': name, 'type': 'SERVER_JS', 'source': open(os.path.join(deploy.D, path)).read()})
    for name, path in deploy.HTML:
        out.append({'name': name, 'type': 'HTML', 'source': open(os.path.join(deploy.D, path)).read()})
    return out, manifest


def main():
    title = arg('--title', 'gasBase')
    execute_as = arg('--execute-as', 'USER_DEPLOYING')
    access = arg('--access', 'ANYONE_ANONYMOUS')
    dry = '--dry-run' in sys.argv
    body, manifest = files(execute_as, access)

    if dry:
        total = sum(len(f['source']) for f in body)
        print('DRY RUN — nothing was sent')
        print('  title       %s' % title)
        print('  files       %d (%d bytes)' % (len(body), total))
        print('  webapp      executeAs=%s access=%s' % (
            manifest['webapp']['executeAs'], manifest['webapp']['access']))
        print('  scopes      %d' % len(manifest.get('oauthScopes', [])))
        print('  would call  POST %s/projects' % API)
        print('              PUT  %s/projects/<id>/content' % API)
        print('              POST %s/projects/<id>/versions' % API)
        print('              POST %s/projects/<id>/deployments' % API)
        return

    tok = deploy.token()

    st, res = deploy.call('POST', API + '/projects', {'title': title}, tok)
    if st != 200:
        raise SystemExit('create failed: %s %s' % (st, str(res)[:300]))
    sid = res['scriptId']
    print('CREATED', sid)

    st, res = deploy.call('PUT', API + '/projects/%s/content' % sid, {'files': body}, tok)
    if st != 200:
        raise SystemExit('push failed: %s %s' % (st, str(res)[:300]))
    print('PUSH', st, len(res.get('files', [])), 'files')

    st, res = deploy.call('POST', API + '/projects/%s/versions' % sid, {'description': title}, tok)
    if st != 200:
        raise SystemExit('version failed: %s %s' % (st, str(res)[:300]))
    vnum = res['versionNumber']
    print('VERSION', vnum)

    st, res = deploy.call('POST', API + '/projects/%s/deployments' % sid, {
        'versionNumber': vnum,
        'manifestFileName': 'appsscript',
        'description': title,
    }, tok)
    if st != 200:
        raise SystemExit('deployment failed: %s %s' % (st, str(res)[:300]))
    dep = res.get('deploymentId')
    url = ''
    for point in res.get('entryPoints', []):
        if point.get('entryPointType') == 'WEB_APP':
            url = point.get('url', '')
    print('DEPLOYED', dep)
    print('URL', url or '(open the project in the editor to copy the /exec URL)')

    out = os.path.join(deploy.SECRETS, 'new_app.json')
    try:
        os.makedirs(deploy.SECRETS, exist_ok=True)
        json.dump({'title': title, 'scriptId': sid, 'deploymentId': dep, 'url': url},
                  open(out, 'w'), indent=2)
        print('WROTE', out)
    except OSError as exc:
        print('could not write %s: %s' % (out, exc))

    if '--adopt' in sys.argv:
        e = deploy.env()
        e['GAS_SCRIPT_ID'] = sid
        e['GAS_DEPLOYMENT_ID'] = dep
        deploy.save(e)
        print('ADOPTED — deploy.py will update this project from now on')


if __name__ == '__main__':
    main()
