# Security

## Where your data lives

In a `gasBase` folder in **your own Google Drive**. There is no gasBase server.
Nothing is copied to us, and there is nothing for us to breach.

## What the app can access

The manifest requests four scopes, and no more:

| Scope | Why |
|---|---|
| `auth/drive` | **Full read and write access to your entire Google Drive.** This is what lets gasBase use Apps Script's native `DriveApp` service. |
| `drive.file` | Create and read only the files gasBase created itself. Used as a fallback when `auth/drive` is not granted. |
| `userinfo.email` | Show which account you are signed in as. |
| `script.external_request` | Call Google APIs (Drive REST, Gmail, Sheets, Docs, Calendar) on your behalf. |
| `script.scriptapp` | Manage its own triggers. |

Be clear about the first one: gasBase **can** read every file in your Drive.
It does not, and the code only ever touches the `gasBase` folder, but the
permission is real and you should judge it as such. The alternative is removing
`auth/drive` from `app/appsscript.json`, which keeps gasBase inside the folder it
created and costs one UrlFetchApp call per storage operation.

A published app holding `auth/drive` also needs Google verification and a CASA
assessment. `health` reports which backend is live.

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
