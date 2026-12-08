# Demo

Static, self-contained presentation walking through the scripted demo
(`npm run demo`): 16 slides, no external assets beyond `demo/img/`.

Served at <https://hauksch.github.io/cacreha/> (GitHub Pages, source: this
folder). Navigate with ← / → / space; slides deep-link via `#<n>`.

Regenerating the screenshots: run the demo (`CCH_PORT=8431 CCH_DATA_DIR=/tmp/…
npm run demo`), walk the flow in a browser (dark theme, 1600×900), capture the
steps login → worklist → workspace → live run → result → export preview →
question chips → OCR result → rule violation → correction → Schuldnermeinschaft
→ Sammelliste → Auswertung → Verwaltung, then convert the PNGs to WebP at
1440 px width into `demo/img/`.

The demo application itself is documented in
[docs/DEMO.md](../docs/DEMO.md).
