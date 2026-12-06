# Changelog

## 0.2.0 — 2026-12-06

### Features

- CI + release engineering (conventions from github.com/hauksch)
- UX/A11y milestone + A/B correctness fixes
- supply-chain review + hardening (audit 12->7 moderates, CSP, build)
- production readiness - auth hardening, lifecycle, data safety, guardrails
- admin conversion studio, prompt preview, trace export, status groups
- chronological tool-call stream + bottom-anchored chat
- xlsx read_table + workspace rework - doc pane left, IFF cards in chat
- inference mode + E2E eval harness against z.ai glm-5.3-flash
- UX/config rework - AI settings, three-pane review, OCR demo, locks
- in-application OCR - Tesseract worker pool with PDF rasterization (ocr)
- IFF debtors rework with deterministic SG derivation; UX improvements
- full management/admin area and A/B reporting layer
- export completes items; review viewer for pdf, mail, images and tables
- two-pane worklist with bulk actions and embedded chat detail (web)
- one-command offline presentation mode (npm run demo) (demo)
- React SPA - chat worklist, item view with live streaming, admin (web)
- Fastify app — auth/roles, intake, runs, queue, export, monitoring (server)
- case-creation agent runtime on pi-mono library tier (agent)
- deterministic intake pipeline with recursive attachment extraction (ingest)
- IFF schema, event-code tables, rule machine, placeholder XML serializer (domain)

### Fixes

- revive document Buffers for OCR + demo OCR wiring + confidence scale (ocr)
- SPA fallback for client-side routes
- per-run isolated demo executors - bulk agent start now works
- serve the SPA by default - resolve web dist from repo layout (demo)
- canonical generated-schema formatting, biome config, unused param

### Refactoring

- review remediation - bug fixes, dedup, structure

### Dokumentation

- README run instructions, retention notes, deferred list; .env.example; dev scripts
- export XML shape, IFF semantics, API, retention, A/B testing (contracts)

### Style

- apply biome markdown formatting
