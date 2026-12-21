# Security

## Where your data lives

In a `gasBase` folder in **your own Google Drive**. There is no gasBase server.
Nothing is copied to us, and there is nothing for us to breach.

## What the app can access

The manifest requests four scopes, and no more:

| Scope | Why |
|---|---|
| `drive.file` | Create and read **only the files gasBase created itself**. It cannot see the rest of your Drive. |
| `userinfo.email` | Show which account you are signed in as. |
| `script.external_request` | Call Google APIs (Drive REST, Gmail, Sheets, Docs, Calendar) on your behalf. |
| `script.scriptapp` | Manage its own triggers. |

If you add `auth/drive` yourself to use the `DriveApp` backend, that changes:
the app can then read your whole Drive. The manifest does not ship with it, and
`health` tells you which backend is actually live.

## API keys

Each project gets its own key, derived per project and stored in the project's
folder in your Drive. Treat it like a password: anyone holding it can call that
project's API.

## What gasBase does not do

- It does not phone home.
- It does not store credentials outside your Drive.
- It does not run a background process; Apps Script executes only when called.

## Reporting a vulnerability

Email egytronic.official@googlemail.com. Please do not open a public issue for
anything that could expose another user's data. We will confirm within 72 hours.

## For self-hosters

`.secrets/` is git-ignored and must stay that way. The OAuth client secret and
`gas_token.json` in that folder are the keys to your deployment — if one leaks,
rotate the OAuth client in Google Cloud Console and re-run
`app/oauth_relogin.py`.
