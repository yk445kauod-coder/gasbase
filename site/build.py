#!/usr/bin/env python3
"""Rebuild the static console (app.html) from the Apps Script sources."""
import pathlib
SRC = pathlib.Path('/workspace/tools/gasbase')
HERE = pathlib.Path(__file__).parent
# the console now lives on pages.dev and embeds the Google-hosted app,
# so each developer runs on their own Drive and quota
html = (HERE / 'app_shell.html').read_text()
(HERE / 'app').mkdir(exist_ok=True)
(HERE / 'app' / 'index.html').write_text(html)
(HERE / 'index.html').write_text((HERE / 'landing.html').read_text())
(HERE / 'ar').mkdir(exist_ok=True)
(HERE / 'ar' / 'index.html').write_text((HERE / 'landing.html').read_text())
(HERE / 'en').mkdir(exist_ok=True)
(HERE / 'en' / 'index.html').write_text((HERE / 'en.html').read_text())
(HERE / 'agents').mkdir(exist_ok=True)
(HERE / 'agents' / 'index.html').write_text((HERE / 'agents.html').read_text())
(HERE / 'brand').mkdir(exist_ok=True)
(HERE / 'brand' / 'index.html').write_text((HERE / 'brand_page.html').read_text())
(HERE / 'go').mkdir(exist_ok=True)
(HERE / 'go' / 'index.html').write_text((HERE / 'go' / 'index.html').read_text())
(HERE / 'start').mkdir(exist_ok=True)
(HERE / 'start' / 'index.html').write_text((HERE / 'start_page.html').read_text())
for slug, src in (('privacy', 'legal_privacy.html'), ('terms', 'legal_terms.html')):
    (HERE / slug).mkdir(exist_ok=True)
    (HERE / slug / 'index.html').write_text((HERE / src).read_text())
print('app/index.html %d bytes · index.html + agents synced' % len(html))
