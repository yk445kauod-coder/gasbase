# gasBase

A backend on your own Google Drive — tables, auth, row-level security, storage, REST and MCP — with a Firebase-style console.

- Console: https://gasbase.pages.dev/app/
- Site (AR): https://gasbase.pages.dev/ar/
- Docs: https://gasbase.pages.dev/docs/
- Brand kit: https://gasbase.pages.dev/brand/

## Layout

| Path | What it is |
|---|---|
| `app/` | Apps Script backend (`*.gs`), console SPA (`App.html`), shell (`Ui.html`), manifest, `deploy.py` |
| `site/` | Static marketing site, docs, agent pages and brand assets (Cloudflare Pages) |

## Free to run

No server in the middle: data lives in each user own Drive folder and the backend runs on their Apps Script quota. No billing account and no custom domain required.

## Deploy backend

```bash
cd app
python3 deploy.py    # PUSH -> VERSION -> DEPLOY
```

Manifest scopes must stay: `drive`, `userinfo.email`, `script.external_request`.

## Deploy site

```bash
cd site
python3 build.py
npx wrangler pages deploy . --project-name=gasbase --branch=main
```

## Support

egytronic.official@googlemail.com

## Team

Built by **[Egytronic team](https://egytronic.pages.dev/)** (Egypt) — Youssef Khamis Ibrahim and contributors.

MIT licensed.
