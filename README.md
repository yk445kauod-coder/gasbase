# gasBase

<p align="center"><img src="brand/banner.svg" alt="gasbase - a backend in your own Drive" width="100%"></p>

A full backend on your own Google Drive — tables, auth, row-level security,
storage, hosting, SQL and MCP agents — with a Firebase-style console. No server,
no invoice, no data outside your account.

| | |
|---|---|
| **Site (AR)** | https://gasbase.pages.dev |
| **Site (EN)** | https://gasbase.pages.dev/en/ |
| **Console** | https://script.google.com/macros/s/AKfycbxe_c3Vj8y1KyPqPSWiIeCbdCOiMjMvNc7tG1gaMJjtl2Syz7A4a9CgGc6dFZhSVm8r/exec |
| **Docs** | https://gasbase.pages.dev/docs/ |
| **Agents (MCP)** | https://gasbase.pages.dev/agents/ |
| **Brand kit** | https://gasbase.pages.dev/brand/ |

## What the app can access

```
`https://www.googleapis.com/auth/drive`            # full Drive, read and write
`https://www.googleapis.com/auth/drive.file`       # files gasBase created
`https://www.googleapis.com/auth/userinfo.email`
`https://www.googleapis.com/auth/script.external_request`
`https://www.googleapis.com/auth/script.scriptapp`
```

**gasBase asks for full Drive access.** Be clear-eyed about what that means:

- it is the only way to reach Apps Script's native `DriveApp` service
- a public OAuth app holding `auth/drive` must go through Google verification
  and a **CASA security assessment** before it can be distributed publicly;
  until then users see the "Google has not verified this app" screen
- if you would rather avoid all of that, delete the `auth/drive` line from
  `app/appsscript.json` and gasBase falls back to `drive.file`, which is
  verification-free but costs a UrlFetchApp call per storage operation

## Two Drive backends

| Backend | Needs | Cost per request |
|---|---|---|
| `native` (default) | `auth/drive` | none - native Apps Script service |
| `rest` (fallback) | `drive.file` | ~1 UrlFetchApp call |

`app/Drive.gs` exposes one `DRV` surface with two implementations. It prefers
`DriveApp` and falls back to the **Drive REST v3 API**
(`UrlFetchApp` + `ScriptApp.getOAuthToken()`) when the scope is not granted, so
the same code runs either way and every call site stays unchanged.

`health` reports which backend is live and how many UrlFetchApp calls you have
spent today:

```
{"service": "gasBase", "drive": "native", "urlfetchToday": 0}
```

## Layout

| Path | What it is |
|---|---|
| `app/` | Apps Script backend (`*.gs`), console SPA (`App.html`), `Drive.gs`, manifest, `deploy.py` |
| `site/` | Marketing site, docs, agent pages, brand assets (Cloudflare Pages) |

## Quick start

**Use it as-is** — open the console, sign in with Google, approve `drive.file`.
Everything is stored in a `gasBase` folder in your Drive.

**Run your own copy**

You need Node 18+, Python 3, and a Google account.

1. **Create the script**

   ```bash
   npx @google/clasp login
   npx @google/clasp create --type webapp --title gasBase
   ```

   Note the `scriptId` it prints and the deployment it creates.

2. **Enable the Apps Script API** for your account:
   https://script.google.com/home/usersettings

3. **Create an OAuth client** (Desktop app) in a Google Cloud project, with the
   Apps Script API enabled:
   https://console.cloud.google.com/apis/credentials
   Download the JSON and keep it out of the repo.

4. **Fill in the credentials** in `.secrets/gasbase.env` (git-ignored):

   ```
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GAS_SCRIPT_ID=...
   GAS_DEPLOYMENT_ID=...
   ```

5. **Authorise once** — this writes `gas_token.json` next to the env file:

   ```bash
   cd app
   python3 oauth_relogin.py
   ```

   It prints an `AUTH_URL`. Open it, approve, and if the browser lands on a
   `127.0.0.1:3000` page that will not load (expected — the listener is on the
   machine that ran the script), copy the whole URL out of the address bar and
   feed it back:

   ```bash
   python3 oauth_relogin.py --callback '<paste it>'
   ```

6. **Deploy**

   ```bash
   python3 deploy.py     # smoke test, push, version, deploy
   ```

`deploy.py` refuses to deploy if the 30 in-memory render checks or the 11
backend checks fail, so a broken build cannot reach your users.

Credentials are looked up in `.secrets/` beside the repo; set
`GASBASE_SECRETS=/path/to/dir` to keep them somewhere else.

Or click *Make a copy* on https://gasbase.pages.dev/start/.

## Deploy the backend (maintainers)

```bash
cd app
python3 deploy.py     # PUSH -> VERSION -> DEPLOY (console + edge deployment)
```

`deploy.py` reads credentials from `../.secrets/gasbase.env` (not in the repo)
and updates both deployments: the console one and `gasBase edge (owner-run)`.

## What works

| Area | Status |
|---|---|
| Tables, indexes, rows, RLS | ✅ |
| Auth (email/password, Google), sessions, per-project keys | ✅ |
| Storage + signed links | ✅ |
| Static hosting + edge functions | ✅ (needs the edge deployment set to *Execute as: Me*) |
| SQL over your tables | ✅ |
| MCP server for Claude / Cursor | ✅ |
| Gmail / Sheets / Docs / Calendar helpers | ⚠️ ask for consent on first use (their scopes are not pre-granted) |

## Limits

Google's own: 6 minutes per request, 15 GB of Drive on the free tier, and
20,000 UrlFetchApp calls a day on a consumer account.

That last one is the real ceiling on the default backend. The console spends
**~1 call per request** (it was 8.7 before cached folder ids stopped being
re-validated over the network), so a free account carries roughly 20,000
operations a day. `health` returns `urlfetchToday` so you can see the number
instead of discovering it when the platform stops answering.

## Team & license

Built by the [Egytronic team](https://egytronic.pages.dev/) · Egypt · MIT.
Support: egytronic.official@googlemail.com
