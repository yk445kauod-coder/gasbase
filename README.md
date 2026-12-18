# gasBase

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

## Why it can be free and unverified

The app asks for exactly three scopes:

```
https://www.googleapis.com/auth/drive.file          # files gasBase created
https://www.googleapis.com/auth/userinfo.email
https://www.googleapis.com/auth/script.external_request
```

`drive.file` is **not** a sensitive or restricted scope, so the OAuth app can be
published to production without Google review and without the CASA assessment
that `auth/drive` would require.

The catch: Apps Script's built-in `DriveApp` refuses to run below `auth/drive`.
So `app/Drive.gs` implements the same surface over the **Drive REST v3 API**
(`UrlFetchApp` + `ScriptApp.getOAuthToken()`), and every call site uses `DRV.*`
instead of `DriveApp.*`. That single file is what keeps the public app
verification-free.

## Layout

| Path | What it is |
|---|---|
| `app/` | Apps Script backend (`*.gs`), console SPA (`App.html`), `Drive.gs`, manifest, `deploy.py` |
| `site/` | Marketing site, docs, agent pages, brand assets (Cloudflare Pages) |

## Quick start

**Use it as-is** — open the console, sign in with Google, approve `drive.file`.
Everything is stored in a `gasBase` folder in your Drive.

**Run your own copy**

```bash
npx @google/clasp login
npx @google/clasp create --type webapp --title gasBase
npx @google/clasp push -f
npx @google/clasp deploy --description "gasBase"
```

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

Google's own: 6 minutes per request, daily trigger and UrlFetch quotas, 15 GB of
Drive on the free tier. gasBase adds none.

## Team & license

Built by the [Egytronic team](https://egytronic.pages.dev/) · Egypt · MIT.
Support: egytronic.official@googlemail.com
