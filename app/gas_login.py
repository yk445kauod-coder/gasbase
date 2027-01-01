#!/usr/bin/env python3
"""Mint app/.secrets from a Google OAuth client, so deploy.py and new_app.py can run.

deploy.py refreshes a token that already exists; this is how the first one is
made without installing clasp:

    python3 app/gas_login.py --client-id 123-abc.apps.googleusercontent.com
    python3 app/gas_login.py --url          # just print the consent link
    python3 app/gas_login.py --manual       # print the link, paste the code back

It opens the consent screen, catches the redirect on 127.0.0.1, swaps the code
for tokens, and writes:

    .secrets/gas_token.json   {"tokens": {access_token, refresh_token, expires_at}}
    .secrets/gasbase.env      GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET (other keys kept)

The client must be a Desktop app, or a Web app with
http://127.0.0.1:<port>/oauth2callback listed under Authorized redirect URIs.
"""
import http.server
import json
import os
import secrets as pysecrets
import socketserver
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser

D = os.path.dirname(os.path.abspath(__file__))
SECRETS = os.path.join(os.path.dirname(D), '.secrets')
ENV = os.path.join(SECRETS, 'gasbase.env')
TOK = os.path.join(SECRETS, 'gas_token.json')

AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
TOKEN = 'https://oauth2.googleapis.com/token'

# script.projects and script.deployments are the two the Apps Script API needs to
# push content and move a deployment. The rest are what the app itself uses.
SCOPES = [
    'https://www.googleapis.com/auth/script.projects',
    'https://www.googleapis.com/auth/script.deployments',
    'https://www.googleapis.com/auth/script.webapp.deploy',
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/script.external_request',
]


def flag(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv) and not sys.argv[i + 1].startswith('--'):
            return sys.argv[i + 1]
        return ''
    return default


def consent_url(client_id, redirect, state):
    return AUTH + '?' + urllib.parse.urlencode({
        'client_id': client_id,
        'redirect_uri': redirect,
        'response_type': 'code',
        'scope': ' '.join(SCOPES),
        'access_type': 'offline',
        'prompt': 'consent',
        'include_granted_scopes': 'true',
        'state': state,
    })


def exchange(client_id, client_secret, code, redirect):
    body = urllib.parse.urlencode({
        'code': code,
        'client_id': client_id,
        'client_secret': client_secret,
        'redirect_uri': redirect,
        'grant_type': 'authorization_code',
    }).encode()
    req = urllib.request.Request(TOKEN, data=body, headers={'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as exc:
        raise SystemExit('exchange failed: %s %s' % (exc.code, exc.read().decode()[:300]))


def catch(port, state):
    """One request, one code. Returns the authorization code."""
    got = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if q.get('state', [''])[0] != state:
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b'state mismatch')
                return
            got['code'] = q.get('code', [''])[0]
            got['error'] = q.get('error', [''])[0]
            msg = b'Done. You can close this window and go back to the terminal.'
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain')
            self.send_header('Content-Length', str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            threading.Thread(target=self.server.shutdown, daemon=True).start()

        def log_message(self, *args):
            pass

    with socketserver.TCPServer(('127.0.0.1', port), Handler) as srv:
        print('waiting on http://127.0.0.1:%d/oauth2callback' % port)
        srv.serve_forever(poll_interval=0.2)
    if got.get('error'):
        raise SystemExit('consent refused: %s' % got['error'])
    if not got.get('code'):
        raise SystemExit('no code came back')
    return got['code']


def read_env():
    out = {}
    if os.path.exists(ENV):
        for line in open(ENV):
            if '=' in line and not line.lstrip().startswith('#'):
                k, v = line.strip().split('=', 1)
                out[k] = v
    return out


def main():
    client_id = flag('--client-id') or os.environ.get('GOOGLE_CLIENT_ID', '')
    client_secret = flag('--client-secret') or os.environ.get('GOOGLE_CLIENT_SECRET', '')
    port = int(flag('--port', '8765'))
    redirect = 'http://127.0.0.1:%d/oauth2callback' % port
    if not client_id:
        raise SystemExit('need --client-id (or GOOGLE_CLIENT_ID in the environment)')

    state = pysecrets.token_urlsafe(16)
    url = consent_url(client_id, redirect, state)
    if flag('--url') == '':
        print(url)
        return

    manual = '--manual' in sys.argv
    print('\nOpen this and approve:\n\n%s\n' % url)
    if manual:
        code = input('paste the code from the redirect URL: ').strip()
    else:
        webbrowser.open(url)
        code = catch(port, state)

    if not client_secret:
        client_secret = input('client secret (from the same OAuth client page): ').strip()
    out = exchange(client_id, client_secret, code, redirect)
    if not out.get('refresh_token'):
        raise SystemExit('Google returned no refresh_token — rerun with prompt=consent (this script sends it) or revoke the app and retry')

    os.makedirs(SECRETS, exist_ok=True)
    json.dump({'tokens': {
        'access_token': out['access_token'],
        'refresh_token': out['refresh_token'],
        'expires_at': int(time.time() * 1000) + int(out.get('expires_in', 3600)) * 1000,
        'scope': out.get('scope', ''),
        'token_type': out.get('token_type', 'Bearer'),
    }}, open(TOK, 'w'), indent=2)
    os.chmod(TOK, 0o600)

    env = read_env()
    env['GOOGLE_CLIENT_ID'] = client_id
    env['GOOGLE_CLIENT_SECRET'] = client_secret
    env.setdefault('GAS_SCRIPT_ID', '')
    env.setdefault('GAS_DEPLOYMENT_ID', '')
    open(ENV, 'w').write('# gasBase credentials — private (chmod 600)\n' +
                         '\n'.join('%s=%s' % (k, v) for k, v in env.items()) + '\n')
    os.chmod(ENV, 0o600)

    print('wrote %s' % TOK)
    print('wrote %s' % ENV)
    if not env.get('GAS_SCRIPT_ID'):
        print('next: fill GAS_SCRIPT_ID and GAS_DEPLOYMENT_ID, or run app/new_app.py to create a new app')


if __name__ == '__main__':
    main()
