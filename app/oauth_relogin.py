#!/usr/bin/env python3
"""Re-authorise the deploy token after the old grant was revoked.

Prints a consent URL, then listens on 127.0.0.1:3000 for the redirect. That
address only resolves on the machine running this file, so the callback can
also be replayed from the copied browser URL:
    python3 oauth_relogin.py --callback 'http://127.0.0.1:3000/callback?code=...'
"""
import base64
import hashlib
import json
import os
import secrets
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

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
SAVE = os.path.join(SECRETS, 'gas_token.json')
PORT = 3000
REDIRECT = 'http://127.0.0.1:%d/callback' % PORT
SCOPES = ['https://www.googleapis.com/auth/script.projects',
          'https://www.googleapis.com/auth/script.processes',
          'https://www.googleapis.com/auth/script.deployments',
          'https://www.googleapis.com/auth/script.scriptapp',
          'https://www.googleapis.com/auth/script.external_request',
          'https://www.googleapis.com/auth/drive',
          'https://www.googleapis.com/auth/spreadsheets',
          'https://www.googleapis.com/auth/documents',
          'https://www.googleapis.com/auth/gmail.send',
          'https://www.googleapis.com/auth/calendar',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/userinfo.profile']

env = {}
for line in open(ENV):
    if '=' in line and not line.startswith('#'):
        k, v = line.strip().split('=', 1)
        env[k] = v
CLIENT_ID, CLIENT_SECRET = env['GOOGLE_CLIENT_ID'], env['GOOGLE_CLIENT_SECRET']

VERIFIER_FILE = os.path.join(SECRETS, 'gas_pkce.json')
MANUAL = '--callback' in sys.argv


def saved_verifier():
    try:
        with open(VERIFIER_FILE) as f:
            return json.load(f).get('verifier')
    except Exception:
        return None


# A manual --callback run is a separate process from the run that printed the
# URL, and the code it carries was issued against that run's challenge. Reuse
# the stored verifier or the exchange fails with invalid_grant.
VERIFIER = (saved_verifier() if MANUAL else None) or base64.urlsafe_b64encode(secrets.token_bytes(64)).rstrip(b'=').decode()
CHALLENGE = base64.urlsafe_b64encode(
    hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b'=').decode()
STATE = secrets.token_urlsafe(24)
AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?' + urllib.parse.urlencode({
    'client_id': CLIENT_ID, 'redirect_uri': REDIRECT, 'scope': ' '.join(SCOPES),
    'response_type': 'code', 'access_type': 'offline', 'prompt': 'consent',
    'state': STATE, 'code_challenge': CHALLENGE, 'code_challenge_method': 'S256'})


def persist_verifier():
    try:
        os.makedirs(os.path.dirname(VERIFIER_FILE), mode=0o700, exist_ok=True)
        with open(VERIFIER_FILE, 'w') as f:
            json.dump({'verifier': VERIFIER, 'state': STATE}, f)
        os.chmod(VERIFIER_FILE, 0o600)
    except Exception as e:
        print('could not persist verifier:', e, flush=True)


def exchange(code):
    data = urllib.parse.urlencode({'grant_type': 'authorization_code', 'code': code,
                                   'redirect_uri': REDIRECT, 'client_id': CLIENT_ID,
                                   'client_secret': CLIENT_SECRET,
                                   'code_verifier': VERIFIER}).encode()
    with urllib.request.urlopen('https://oauth2.googleapis.com/token', data, timeout=30) as r:
        tok = json.load(r)
    req = urllib.request.Request('https://www.googleapis.com/oauth2/v2/userinfo',
                                 headers={'Authorization': 'Bearer ' + tok['access_token']})
    with urllib.request.urlopen(req, timeout=30) as r:
        ui = json.load(r)
    now = int(time.time() * 1000)
    sess = {'tokens': {'access_token': tok['access_token'],
                       'refresh_token': tok.get('refresh_token', ''),
                       'expires_at': now + int(tok.get('expires_in', 3600)) * 1000,
                       'scope': tok.get('scope', ' '.join(SCOPES)),
                       'token_type': tok.get('token_type', 'Bearer')},
            'user': {'id': str(ui.get('id', '')), 'email': ui.get('email', ''),
                     'name': ui.get('name', '')}}
    os.makedirs(os.path.dirname(SAVE), mode=0o700, exist_ok=True)
    with open(SAVE, 'w') as f:
        json.dump(sess, f, indent=2)
    os.chmod(SAVE, 0o600)
    print('AUTH_SUCCESS', sess['user']['email'],
          'refresh:', bool(sess['tokens']['refresh_token']), flush=True)
    return sess


if '--callback' in sys.argv:
    raw = sys.argv[sys.argv.index('--callback') + 1]
    q = urllib.parse.parse_qs(urllib.parse.urlparse(raw).query)
    if q.get('error'):
        raise SystemExit('Google said: ' + q['error'][0])
    exchange(q['code'][0])
    raise SystemExit(0)


if not MANUAL:
    persist_verifier()


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body):
        b = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == '/health':
            return self._send(200, 'ok')
        if u.path != '/callback':
            return self._send(404, 'not found')
        q = urllib.parse.parse_qs(u.query)
        if q.get('state', [''])[0] != STATE:
            return self._send(400, 'state mismatch')
        try:
            sess = exchange(q['code'][0])
            self._send(200, '<h2>ok</h2>' + sess['user']['email'])
            threading.Thread(target=lambda: (time.sleep(1), os._exit(0)), daemon=True).start()
        except Exception as e:
            print('AUTH_FAILED', repr(e), flush=True)
            self._send(500, 'failed')


print('AUTH_URL', AUTH_URL, flush=True)
print('STATE', STATE, flush=True)
HTTPServer(('127.0.0.1', PORT), H).serve_forever()
