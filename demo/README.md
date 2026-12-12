# Demo

Static, self-contained customer presentation walking through the scripted
demo (`npm run demo`): 16 slides in 6 sections — no external assets beyond
`demo/img/`.

Served at <https://hauksch.github.io/cacreha/> (GitHub Pages). Navigate with
← / → / space; slides deep-link via `#<n>`.

Sections: „Der Vorgang“ → „Der Agent arbeitet“ → „Der Agent fragt“ →
„Geprüfte Qualität“ → „Freigabe & Export“ → „Für den Betrieb gebaut“.

Regenerating the screenshots: run the demo (`CCH_PORT=8431 CCH_DATA_DIR=/tmp/…
npm run demo`), walk the flow in a browser (dark theme, 1600×900), capture
worklist → workspace → live run → result → Schuldnermeinschaft → Sammelliste →
question chips → OCR result → rule violation → correction → export preview →
Auswertung → Verwaltung, then convert the PNGs to WebP at 1440 px width into
`demo/img/`.

The demo application itself is documented in
[docs/DEMO.md](../docs/DEMO.md).
