# gasBase edge data plane

The console's data path used to be Apps Script -> Drive REST, where every read
cost one `UrlFetchApp` call against a 20,000/day ceiling. This worker serves the
same `{action, project, payload}` envelope from Workers KV instead, so data
stops touching Google entirely.

Documents use the same keys as the Drive store (`j:<pid>:<name>`), so a project
can be mirrored over and cut over without a schema migration.

## Deploy

```bash
curl -X POST -H "Authorization: Bearer $CF_TOKEN" \
  -F 'manifest={}' -F "_worker.js=@_worker.js" \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/pages/projects/gasbase-edge/deployments"
```

## Implemented

`health`, `projects`, `projectCreate`, `tables`, `tableCreate`, `rows`,
`rowInsert`, `rowUpdate`, `rowDelete`, `changes`.

Smoke-tested end to end on `gasbase-edge.pages.dev`: project -> table -> row ->
read back -> change feed.

## Not yet

Auth and sessions, RLS enforcement, `sql`, files/upload, `rtPoll`. The console
still talks to Apps Script until those land and `useApi` is pointed here.
