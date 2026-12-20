#!/usr/bin/env python3
"""Firebase REST compatibility suite.

Asserts the response shapes documented in firebase-tools src/emulator/auth/apiSpec.ts
against the gasBase emulator shim. Run: python3 test/firebase-compat.py
"""
import base64, json, os, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import drive_key  # noqa: E402

PID = 'p8d189d8262'
K = drive_key.service_key(PID)
BASE = 'https://gasbase.pages.dev/emu'
Q = '?p=%s&k=%s' % (PID, K)
EMAIL = 'compat+%d@test.com' % int(time.time())

results = []


def call(svc, path, body=None, method=None, ctype=None):
    sep = '&' if '?' in path else '?'
    url = BASE + '/' + svc + '/' + path + sep + Q[1:]
    if isinstance(body, bytes):
        data = body
    elif body is not None:
        data = json.dumps(body).encode()
    else:
        data = None
    req = urllib.request.Request(url, data=data, method=method or ('POST' if data else 'GET'),
                                headers={'Content-Type': ctype or 'application/json',
                                         'User-Agent': 'gasbase-compat/1.0'})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=180) as x:
                st, out = x.status, json.loads(x.read().decode() or '{}')
        except urllib.error.HTTPError as e:
            try:
                st, out = e.code, json.loads(e.read().decode())
            except Exception:
                st, out = e.code, {}
        blob = json.dumps(out)
        if any(w in blob for w in ('temporary Google limit', 'Rate limit', 'too many', 'quota', 'try again')):
            time.sleep(6 + attempt * 4)
            continue
        return st, out
    return st, out


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('  PASS  ' if ok else '  FAIL  ') + name + (('  ' + detail) if detail else ''))


def auth(ep, body):
    return call('auth', 'identitytoolkit.googleapis.com/v1/accounts:' + ep, body)


def b64u(o):
    return base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')


print('\n== Auth (apiSpec.ts shapes) ==')
st, r = auth('signUp', {'email': EMAIL, 'password': 'pass1234'})
check('signUp -> idToken', st == 200 and 'idToken' in r, str(r)[:70])
st, r = auth('signInWithPassword', {'email': EMAIL, 'password': 'pass1234'})
check('signInWithPassword -> registered', r.get('registered') is True)
st, r = auth('createAuthUri', {'identifier': EMAIL, 'continueUri': 'http://x'})
check('createAuthUri existing -> signinMethods[password]', r.get('signinMethods') == ['password'])
st, r = auth('createAuthUri', {'identifier': 'nobody@test.com', 'continueUri': 'http://x'})
check('createAuthUri unknown -> registered false', r.get('registered') is False)
st, r = auth('lookup', {'email': [EMAIL]})
check('lookup -> users[]', isinstance(r.get('users'), list) and len(r['users']) >= 1, str(r)[:60])
st, r = auth('sendOobCode', {'requestType': 'PASSWORD_RESET', 'email': EMAIL})
oob = r.get('oobCode')
check('sendOobCode -> oobCode', bool(oob))
st, r = auth('resetPassword', {'oobCode': oob, 'newPassword': 'newpass999'})
check('resetPassword -> requestType', r.get('requestType') == 'PASSWORD_RESET')
st, r = auth('signInWithPassword', {'email': EMAIL, 'password': 'newpass999'})
check('signIn with new password', r.get('registered') is True)
jwt = b64u({'alg': 'RS256'}) + '.' + b64u({'email': 'idp+' + EMAIL, 'sub': '1'}) + '.s'
st, r = auth('signInWithIdp', {'postBody': 'id_token=' + jwt + '&providerId=google.com', 'requestUri': 'http://x'})
check('signInWithIdp -> providerId google.com', r.get('providerId') == 'google.com')
st, r = auth('sendVerificationCode', {'phoneNumber': '+201234567890'})
sess = r.get('sessionInfo', '')
check('sendVerificationCode -> sessionInfo', bool(sess))
st, r = auth('signInWithPhoneNumber', {'phoneNumber': '+201234567890', 'sessionInfo': sess})
check('signInWithPhoneNumber -> localId', bool(r.get('localId')))
st, r = auth('signInWithPhoneNumber', {'phoneNumber': '+201234567890', 'code': '000000'})
check('phone wrong code -> 400', st == 400)
st, r = call('auth', 'securetoken.googleapis.com/v1/token',
             {'grant_type': 'refresh_token', 'refresh_token': 'emu'})
check('token refresh -> access_token', 'access_token' in r)

print(chr(10) + '== Auth: email link, github, multipart ==')
st, r = auth('sendOobCode', {'requestType': 'EMAIL_SIGNIN', 'email': EMAIL, 'continueUrl': 'http://x'})
oob2 = r.get('oobCode')
check('sendOobCode(EMAIL_SIGNIN) -> oobCode', bool(oob2))
st, r = auth('signInWithEmailLink', {'oobCode': oob2})
check('signInWithEmailLink -> localId', bool(r.get('localId')))

try:
    gh = os.environ.get('GITHUB_TOKEN', '')
    st, r = auth('signInWithIdp', {'postBody': 'access_token=' + gh + '&providerId=github.com',
                                   'requestUri': 'http://x'})
    check('signInWithIdp(github) -> providerId', r.get('providerId') == 'github.com')
except Exception as e:  # noqa: BLE001
    check('signInWithIdp(github) -> providerId', False, str(e)[:40])

b = '----gb' + str(int(time.time()))
mp = (('--' + b + '\r\nContent-Type: application/json\r\n\r\n' +
       json.dumps({'name': 'mp-upload.txt', 'contentType': 'text/plain'}) +
       '\r\n--' + b + '\r\nContent-Type: text/plain\r\n\r\n' +
       'hello multipart body' + '\r\n--' + b + '--\r\n').encode())
st, r = call('storage', 'v0/b/gasbase/o?uploadType=multipart', mp,
             ctype='multipart/related; boundary=' + b)
check('multipart upload -> name', st == 200 and 'mp-upload.txt' in str(r.get('name', '')), str(r)[:60])

print('\n== Firestore ==')
st, r = call('firestore', 'v1/projects/x/databases/(default)/documents/h')
check('list documents', st == 200 and isinstance(r.get('documents'), list))
st, r = call('firestore', 'v1/projects/x/databases/(default)/documents:runQuery',
             {'structuredQuery': {'from': [{'collectionId': 'h'}], 'limit': 2}})
check('runQuery -> [{document}]', st == 200 and isinstance(r, list) and 'document' in r[0])
st, r = call('firestore', 'v1/projects/x/databases/(default)/documents/h',
             {'fields': {'u': {'stringValue': 'compat-' + str(int(time.time()))}}})
check('create document -> name', st == 200 and '/h/' in r.get('name', ''))

print('\n== Storage ==')
st, r = call('storage', 'v0/b/gasbase/o?name=compat.txt', b'compat payload'.decode(), 'POST')
check('upload -> name', st == 200 and 'compat.txt' in r.get('name', ''))
st, r = call('storage', 'v0/b/gasbase/o')
check('list -> items[]', isinstance(r.get('items'), list) and len(r['items']) > 0)

print('\n== Realtime ==')
st, r = call('rt', 'poll?tables=h&wait=2')
check('poll -> cursor+events', 'cursor' in r and isinstance(r.get('events'), list))

bad = [n for n, ok, _ in results if not ok]
print('\n%d checks · %d passed · %d failed' % (len(results), len(results) - len(bad), len(bad)))
if bad:
    print('FAILED: ' + ', '.join(bad))
sys.exit(1 if bad else 0)
