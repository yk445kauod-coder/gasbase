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

## Endpoints

Source of truth: `app/Code.gs` (`doGet`, `doPost`, `dispatch_`, `PUBLIC_ACTIONS`, `HANDLERS`) and `app/Agents.gs` (`MCP_TOOLS`).

The web app exposes one router URL. Every request sends `{ action, project, ...payload }` as query parameters (`GET`) or JSON body (`POST`). `GET` also supports `?site=<site>&path=<path>` to serve a published site directly and `?table=<table>` as shorthand for `action=rows`. All actions not in `PUBLIC_ACTIONS` require a key or session in `dispatch_`.

### REST API

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/?site=<site>&path=<path>` | no | Serve a published site page directly |
| GET | `/?table=<table>` | yes | Shorthand for `action=rows` |
| GET/POST | `?action=health` | no | Health probe exercising the data path |
| GET/POST | `?action=instance` | no | Public instance info (web app URL, edge status, signup flag) |
| GET/POST | `?action=authInfo` | no | Check whether Google sign-in and signup are enabled |
| GET/POST | `?action=authz` | no | Check external-request permission and return consent URL |
| GET/POST | `?action=whoami` | no | Return caller role, user ID, email, and developer ID |
| GET/POST | `?action=plans` | no | List available plans |
| GET/POST | `?action=oauthProviders` | no | List configured OAuth providers |
| GET/POST | `?action=oauthConfig` | yes | Update OAuth provider configuration (service key) |
| GET/POST | `?action=googleSignIn` | no | Sign in an end user with a Google ID token |
| GET/POST | `?action=authGoogleEdge` | yes | Edge-assisted Google sign-in |
| GET/POST | `?action=edgeKeyInit` | yes | Initialize edge key |
| GET/POST | `?action=githubStart` | no | Start GitHub OAuth flow |
| GET/POST | `?action=githubCallback` | no | Complete GitHub OAuth callback |
| GET/POST | `?action=devLogin` | no | Developer email/password login |
| GET/POST | `?action=devSignup` | no | Developer account signup |
| GET/POST | `?action=devGoogle` | no | Developer Google sign-in |
| GET/POST | `?action=devMe` | yes | Get current developer profile (dev token) |
| GET/POST | `?action=devUpdate` | yes | Update current developer profile (dev token) |
| GET/POST | `?action=devPassword` | yes | Set or change developer password (dev token) |
| GET/POST | `?action=devLogoutEverywhere` | yes | Revoke all sessions for the developer (dev token) |
| GET/POST | `?action=devDeleteAccount` | yes | Delete developer account (dev token) |
| GET/POST | `?action=projects` | yes | List projects (dev token) |
| GET/POST | `?action=projectCreate` | yes | Create a project and its keys (dev token) |
| GET/POST | `?action=projectRename` | yes | Rename a project (dev token) |
| GET/POST | `?action=projectRotate` | yes | Rotate project keys (dev token) |
| GET/POST | `?action=projectDelete` | yes | Delete a project (dev token) |
| GET/POST | `?action=projectStats` | yes | Get project statistics (dev token) |
| GET/POST | `?action=projectUsage` | yes | Get project usage metrics (dev/service) |
| GET/POST | `?action=devUsage` | yes | Get developer usage metrics (dev token) |
| GET/POST | `?action=analyticsEvent` | yes | Record an analytics event |
| GET/POST | `?action=analytics` | yes | Get analytics summary (dev token) |
| GET/POST | `?action=logError` | yes | Push a log/error entry |
| GET/POST | `?action=logs` | yes | List project logs (dev token) |
| GET/POST | `?action=logsClear` | yes | Clear project logs (dev token) |
| GET/POST | `?action=diag` | yes | Get project diagnostic info (dev token) |
| GET/POST | `?action=tables` | yes | List project tables (dev/service) |
| GET/POST | `?action=tableCreate` | yes | Create a table with columns and policies (dev token) |
| GET/POST | `?action=tableAlter` | yes | Alter table schema/policies (dev token) |
| GET/POST | `?action=tableCompact` | yes | Compact a table (dev/service) |
| GET/POST | `?action=tableDrop` | yes | Drop a table (dev token) |
| GET/POST | `?action=rlsEnable` | yes | Enable row-level security for project (dev token) |
| GET/POST | `?action=rows` | yes | Query rows (subject to table RLS) |
| GET/POST | `?action=rowCount` | yes | Count rows (subject to table RLS) |
| GET/POST | `?action=rowAggregate` | yes | Aggregate rows (subject to table RLS) |
| GET/POST | `?action=rowCheck` | yes | Check caller permissions on a table |
| GET/POST | `?action=remoteConfig` | no | Read project Remote Config |
| GET/POST | `?action=remoteConfigSet` | yes | Update project Remote Config |
| GET/POST | `?action=rowInsert` | yes | Insert one or more rows (subject to table RLS) |
| GET/POST | `?action=rowUpdate` | yes | Update matching row(s) (subject to table RLS) |
| GET/POST | `?action=rowDelete` | yes | Delete matching row(s) (subject to table RLS) |
| GET/POST | `?action=changes` | yes | List change events since a cursor (service/user/anon) |
| GET/POST | `?action=signup` | yes | End-user email/password signup |
| GET/POST | `?action=login` | yes | End-user email/password login |
| GET/POST | `?action=me` | yes | Get current end-user profile (user session) |
| GET/POST | `?action=users` | yes | List project end users (dev/service) |
| GET/POST | `?action=userCreate` | yes | Create an end user (dev token) |
| GET/POST | `?action=userDelete` | yes | Delete an end user (dev token) |
| GET/POST | `?action=userResetCode` | yes | Generate password reset code (dev/service) |
| GET/POST | `?action=userReset` | yes | Reset end-user password with code |
| GET/POST | `?action=userPassword` | yes | Set end-user password (dev/service) |
| GET/POST | `?action=files` | yes | List stored files (dev/service/user) |
| GET/POST | `?action=upload` | yes | Upload a file (service/user) |
| GET/POST | `?action=download` | yes | Download a file (service/user) |
| GET/POST | `?action=fileDelete` | yes | Delete a file (dev/service) |
| GET/POST | `?action=projectExport` | yes | Export project as JSON backup (dev/service) |
| GET/POST | `?action=projectImport` | yes | Import project JSON backup (dev/service) |
| GET/POST | `?action=sitePut` | yes | Upload an HTML page to a site (dev/service) |
| GET/POST | `?action=siteList` | yes | List pages in a site (dev/service) |
| GET/POST | `?action=siteGet` | yes | Get a published site page |
| GET/POST | `?action=siteDelete` | yes | Delete a site page (dev/service) |
| GET/POST | `?action=siteConfig` | yes | View hosting config (dev/service) |
| GET/POST | `?action=siteSettings` | yes | Update hosting settings (dev/service) |
| GET/POST | `?action=siteFiles` | yes | List hosting files (dev/service) |
| GET/POST | `?action=siteFilePut` | yes | Upload a hosting file (dev/service) |
| GET/POST | `?action=siteFileDel` | yes | Delete a hosting file (dev/service) |
| GET/POST | `?action=siteDeploys` | yes | List site deployments (dev/service) |
| GET/POST | `?action=siteRollback` | yes | Rollback a site deployment (dev token) |
| GET/POST | `?action=siteFolderDelete` | yes | Delete a site folder (dev token) |
| GET/POST | `?action=sitePublish` | yes | Publish a site (dev/service) |
| GET/POST | `?action=siteEnvSet` | yes | Set site environment variable (dev/service) |
| GET/POST | `?action=siteEnvDel` | yes | Delete site environment variable (dev/service) |
| GET/POST | `?action=siteBindingSet` | yes | Set site binding (dev/service) |
| GET/POST | `?action=siteBindingDel` | yes | Delete site binding (dev/service) |
| GET/POST | `?action=siteFnPut` | yes | Upload an edge function (dev/service) |
| GET/POST | `?action=siteFnGet` | yes | Get an edge function (dev/service) |
| GET/POST | `?action=siteFnDel` | yes | Delete an edge function (dev/service) |
| GET/POST | `?action=siteFnRun` | yes | Invoke an edge function (dev/service) |
| GET/POST | `?action=siteSourceSet` | yes | Set site source config (dev/service) |
| GET/POST | `?action=siteHookGet` | yes | Get GitHub webhook config (dev token) |
| GET/POST | `?action=siteHookSet` | yes | Set GitHub webhook config (dev token) |
| GET/POST | `?action=siteHookVerify` | yes | Verify GitHub webhook signature |
| GET/POST | `?action=siteHookPublish` | yes | Publish from GitHub webhook |
| GET/POST | `?action=siteGithubPreview` | yes | Preview GitHub repo deploy (dev/service) |
| GET/POST | `?action=siteGithubConnect` | yes | Connect GitHub repo to site (dev/service) |
| GET/POST | `?action=siteGithubStatus` | yes | Get GitHub connection status (dev/service) |
| GET/POST | `?action=siteGithubDisconnect` | yes | Disconnect GitHub repo (dev/service) |
| GET/POST | `?action=siteGithubRepos` | yes | List GitHub repositories (dev/service) |
| GET/POST | `?action=siteGithubBranches` | yes | List GitHub branches (dev/service) |
| GET/POST | `?action=siteDomainGet` | yes | Get custom domain config (dev/service) |
| GET/POST | `?action=siteDomainSet` | yes | Set custom domain config (dev/service) |
| GET/POST | `?action=siteDomainAttach` | yes | Attach custom domain (dev/service) |
| GET/POST | `?action=siteDomainDetach` | yes | Detach custom domain (dev/service) |
| GET/POST | `?action=siteRateSet` | yes | Set site rate limit (dev/service) |
| GET/POST | `?action=siteDomainVerify` | yes | Verify custom domain (dev/service) |
| GET/POST | `?action=siteGithubDeploy` | yes | Deploy site from GitHub (dev/service) |
| GET/POST | `?action=siteFnCron` | yes | Configure edge function cron (dev/service) |
| GET/POST | `?action=siteCronTick` | no | Trigger scheduled site cron tick |
| GET/POST | `?action=sitePreview` | yes | Preview a site deployment (dev/service) |
| GET/POST | `?action=siteGithubSync` | yes | Sync site from GitHub (dev/service) |
| GET/POST | `?action=siteGithubToken` | yes | Set GitHub PAT (service key) |
| GET/POST | `?action=siteServe` | no | Serve a published site path (bytes/mime/function) |
| GET/POST | `?action=siteEnv` | no | Get public environment variables for a site |
| GET/POST | `?action=siteByDomain` | no | Resolve site by custom domain |
| GET/POST | `?action=siteFn` | no | Invoke a published site edge function |
| GET/POST | `?action=agentManifest` | yes | Get MCP agent manifest and keys (dev/service) |
| GET/POST | `?action=fileShare` | yes | Create/update file share link (dev/service) |
| GET/POST | `?action=sendEmail` | yes | Send email via owner Gmail (dev/service) |
| GET/POST | `?action=createEvent` | yes | Create Google Calendar event (dev/service) |
| GET/POST | `?action=createDoc` | yes | Create Google Doc (dev/service) |
| GET/POST | `?action=sheetAppend` | yes | Append rows to Google Sheet (dev/service) |
| GET/POST | `?action=sheetRead` | yes | Read rows from Google Sheet (dev/service) |
| GET/POST | `?action=sql` | yes | Run SQL statement(s) (subject to RLS) |
| GET/POST | `?action=s3BucketCreate` | yes | Create S3-like storage bucket (dev/service) |
| GET/POST | `?action=s3Buckets` | yes | List buckets (dev/service/user/anon) |
| GET/POST | `?action=s3BucketDelete` | yes | Delete a bucket (dev token) |
| GET/POST | `?action=s3Put` | yes | Upload an object (dev/service/user) |
| GET/POST | `?action=s3Get` | yes | Read an object (key/session or signed `sig`) |
| GET/POST | `?action=s3Head` | yes | Get object metadata (dev/service/user/anon) |
| GET/POST | `?action=s3List` | yes | List objects (dev/service/user/anon) |
| GET/POST | `?action=s3Delete` | yes | Delete an object (dev/service) |
| GET/POST | `?action=s3Copy` | yes | Copy an object (dev/service) |
| GET/POST | `?action=s3Presign` | yes | Generate presigned object URL (dev/service) |
| GET/POST | `?action=s3Verify` | yes | Verify a presigned object signature |
| GET/POST | `?action=s3Stat` | yes | Get storage usage stats (dev/service) |
| GET/POST | `?action=rtChanges` | yes | Get real-time changes |
| GET/POST | `?action=rtPoll` | yes | Poll for real-time changes |
| GET/POST | `?action=rtSnapshot` | yes | Get real-time row snapshot with cursor |
| GET/POST | `?action=rtHistory` | yes | Get real-time change history |

### MCP Tools

Configured via `agentManifest` (`app/Agents.gs`), authenticated with `GASBASE_KEY` (project service key).

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| MCP | `mb_list_projects` | yes | All projects |
| MCP | `mb_create_project` | yes | Create a project and its keys |
| MCP | `mb_list_tables` | yes | Project tables |
| MCP | `mb_create_table` | yes | Create a table with columns and policies |
| MCP | `mb_describe_table` | yes | Table columns and types |
| MCP | `mb_alter_table` | yes | Add or remove a column |
| MCP | `mb_drop_table` | yes | Drop a table and its rows |
| MCP | `mb_sql` | yes | Run SQL: joins, aggregation, DDL |
| MCP | `mb_sql_preview` | yes | Check the impact of a statement before running it |
| MCP | `mb_generate_types` | yes | Generate TypeScript types |
| MCP | `mb_query_rows` | yes | Read rows with filter, order and limit |
| MCP | `mb_insert_rows` | yes | Insert one or many rows |
| MCP | `mb_upsert_rows` | yes | Insert or merge on a key |
| MCP | `mb_update_row` | yes | Update a row |
| MCP | `mb_update_where` | yes | Update every matching row |
| MCP | `mb_delete_row` | yes | Delete a row |
| MCP | `mb_delete_where` | yes | Delete by filter and return what was deleted |
| MCP | `mb_count_rows` | yes | Count or aggregate rows |
| MCP | `mb_aggregate` | yes | sum/avg/min/max/count |
| MCP | `mb_search` | yes | Text search across columns |
| MCP | `mb_create_bucket` | yes | Create a storage bucket |
| MCP | `mb_list_buckets` | yes | Buckets and their sizes |
| MCP | `mb_delete_bucket` | yes | Delete a bucket and its objects |
| MCP | `mb_put_object` | yes | Upload an object (text or base64) |
| MCP | `mb_get_object` | yes | Read an object |
| MCP | `mb_head_object` | yes | Object metadata without its content |
| MCP | `mb_list_objects` | yes | List by key prefix |
| MCP | `mb_copy_object` | yes | Copy an object |
| MCP | `mb_delete_object` | yes | Delete objects |
| MCP | `mb_presign` | yes | Signed URL that expires after a delay |
| MCP | `mb_storage_stat` | yes | Total storage |
| MCP | `mb_snapshot` | yes | Row snapshot with a cursor |
| MCP | `mb_watch` | yes | Wait for a realtime change |
| MCP | `mb_changes` | yes | Stream changes immediately |
| MCP | `mb_upload_file` | yes | Upload a file (base64) |
| MCP | `mb_list_files` | yes | Stored files |
| MCP | `mb_create_user` | yes | End user (email/password) |
| MCP | `mb_list_users` | yes | Project users |
| MCP | `mb_publish_site` | yes | Publish an HTML page as a site |
| MCP | `mb_list_sites` | yes | Published pages |
| MCP | `mb_bootstrap` | yes | Build a whole app in one call |
| MCP | `mb_send_email` | yes | Send email from the owner account |
| MCP | `mb_create_event` | yes | Calendar event with invites |
| MCP | `mb_create_doc` | yes | New Google Doc |
| MCP | `mb_sheet_append` | yes | Append rows to a Google Sheet |
| MCP | `mb_sheet_read` | yes | Read a Google Sheet |
| MCP | `mb_export_project` | yes | JSON backup |
| MCP | `mb_import_project` | yes | Restore a backup |
| MCP | `mb_api_reference` | yes | Full API reference |
| MCP | `mb_guide` | yes | Short guides: sql/storage/realtime/rls |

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
