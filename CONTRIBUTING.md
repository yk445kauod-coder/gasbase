# Contributing to gasBase

Thanks for helping. gasBase turns a Google Drive folder into a backend: tables, auth,
row-level security, storage, REST and MCP, with a Firebase-style console.

## Before you start

- Open an issue before building anything large.
- Issues labelled `good first issue` are scoped for a first contribution.
- Be kind: see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Layout

| Path | What it is |
|---|---|
| `app/` | The Google Apps Script backend (`*.gs`) and its Python deploy helpers |
| `app/test/`, `app/tests/` | Smoke tests and harnesses |
| `site/` | The static console |

## Checks before you push

```bash
python3 -m py_compile app/*.py
node --check app/test/smoke.js
python3 app/tests/app-harness.py   # if you changed the backend
```

There is no local build step: the backend runs on Google Apps Script and the console is
plain HTML.

## Pull requests

- One topic per pull request.
- Say how you tested it, and against which Google account or mock.
- Never commit credentials, script IDs or Drive folder IDs from your own account.

## Commit messages

Short imperative subject line, then a body explaining why.
