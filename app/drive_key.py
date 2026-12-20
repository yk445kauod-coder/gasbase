"""Read the project's service key from Drive (dev tooling only)."""
import json, urllib.parse, urllib.request
import deploy

def _get(url, tok):
    r = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + tok})
    with urllib.request.urlopen(r, timeout=60) as x:
        return json.loads(x.read().decode())

def service_key(pid):
    tok = deploy.token()
    q = urllib.parse.quote("name = 'projects.json' and trashed = false")
    fid = _get('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id)', tok)['files'][0]['id']
    data = _get('https://www.googleapis.com/drive/v3/files/%s?alt=media' % fid, tok)
    return [p for p in data['projects'] if p['id'] == pid][0]['serviceKey']
