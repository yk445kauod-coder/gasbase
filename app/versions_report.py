#!/usr/bin/env python3
"""Apps Script caps a project at 200 versions and the API cannot delete them.

This prints the keep list to select against in the editor's bulk delete, and
can drop deployments that nobody uses (a deployment holds its version alive).
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deploy  # noqa: E402


def paged(url, key, tok):
    out, page = [], None
    while True:
        u = url + '?pageSize=200' + ('&pageToken=' + page if page else '')
        st, res = deploy.call('GET', u, None, tok)
        if st != 200:
            raise SystemExit('list failed %s: %s' % (st, str(res)[:200]))
        out += res.get(key, [])
        page = res.get('nextPageToken')
        if not page:
            return out


def main():
    e = deploy.env()
    tok, sid = deploy.token(), e['GAS_SCRIPT_ID']
    versions = sorted(v['versionNumber'] for v in paged(
        'https://script.googleapis.com/v1/projects/%s/versions' % sid, 'versions', tok))
    deps = paged('https://script.googleapis.com/v1/projects/%s/deployments' % sid, 'deployments', tok)
    print('versions: %d / 200' % len(versions))
    for d in deps:
        c = d.get('deploymentConfig', {})
        print('  deployment %s v%s  %s' % (d.get('deploymentId'), c.get('versionNumber'),
                                           c.get('description', '')))
    live = {d.get('deploymentConfig', {}).get('versionNumber') for d in deps} - {None}
    keep = sorted(live | set(versions[-5:]))
    print('\nKEEP (deployed + last 5): %s' % keep)
    print('SAFE TO DELETE: %d versions' % (len(versions) - len(keep)))
    print('')
    print('Editor: Project History (clock icon) -> Bulk delete versions ->')
    print('select everything except the KEEP list -> Delete.')


if __name__ == '__main__':
    main()
