# Betrieb (Operations)

Everything needed to run casecreationharness in production. Development is covered in the
[README](../README.md); the demo is covered in [DEMO.md](./DEMO.md).

## First boot

```bash
npm install
npm run build
CCH_ADMIN_PASSWORD='<strong password>' CCH_MODEL='glm-5.3-flash' npm start
```

- `CCH_ADMIN_PASSWORD` seeds the initial `admin` user **only while the users table is
  empty**; change the password afterwards in Verwaltung → Benutzer. The boot refuses to
  fail silently: without users and without the variable, startup logs a loud warning and
  login is impossible until a user exists.
- Without a configured KI-Modell (Verwaltung → Einstellungen or `CCH_MODEL`) the UI and
  all non-run features work; every run fails clearly. Boot logs a warning.
- The data directory (`CCH_DATA_DIR`, default `./data`) holds the SQLite database, the
  file store and OCR caches. It must be writable — boot fails fast otherwise.

## Environment variables

| Variable                                | Default              | Purpose                                                                                                                                                         |
| --------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CCH_PORT` / `CCH_HOST`                 | `8420` / `127.0.0.1` | HTTP listener. Bind `0.0.0.0` only behind a reverse proxy.                                                                                                      |
| `CCH_DATA_DIR`                          | `./data`             | SQLite DB + file store + OCR language cache.                                                                                                                    |
| `CCH_ADMIN_PASSWORD`                    | —                    | Seeds the first `admin` (empty users table only).                                                                                                               |
| `CCH_PROVIDER` / `CCH_MODEL`            | `anthropic` / —      | Initial LLM settings; runtime changes happen in Verwaltung → Einstellungen. Provider API keys come from the provider's standard env (e.g. `ANTHROPIC_API_KEY`). |
| `CCH_THINKING`                          | `medium`             | Initial thinking level.                                                                                                                                         |
| `CCH_RETENTION_DAYS`                    | `14`                 | Days after terminal state until PII is purged (runtime-changeable).                                                                                             |
| `CCH_QUEUE_CONCURRENCY`                 | `1`                  | Parallel batch-queue jobs.                                                                                                                                      |
| `CCH_MAX_CONCURRENT_RUNS`               | `4`                  | Hard cap for simultaneously executing agent runs (token-budget guard).                                                                                          |
| `CCH_OCR_CONCURRENCY` / `CCH_OCR_LANGS` | cores-1 / `deu+eng`  | OCR worker pool.                                                                                                                                                |
| `CCH_COOKIE_SECURE`                     | `false`              | Set `Secure` on the session cookie — **enable behind TLS**.                                                                                                     |
| `CCH_LOG_LEVEL`                         | `info`               | Pino level (`silent` disables request logs). Cookies/API keys are redacted.                                                                                     |
| `CCH_SHUTDOWN_GRACE_S`                  | `30`                 | Seconds to wait for active runs on SIGTERM before giving up.                                                                                                    |
| `CCH_BACKUP_DIR`                        | `<dataDir>/backups`  | Snapshot target for `npm run db:backup`.                                                                                                                        |
| `CCH_WEB_DIST`                          | —                    | Serve the SPA from this directory (production: `packages/web/dist`).                                                                                            |

## Releases

```bash
npm run release -- --dry-run        # Vorschau: nächste Version + Changelog-Ausschnitt
npm run release -- --minor          # oder --patch/--major
git push origin main --follow-tags  # nach dem Release
```

Das Skript (`scripts/release.ts`) läuft zuerst das komplette `npm run verify`-Gate, dann:
Versionsbump in allen Workspace-`package.json`, `CHANGELOG.md`-Abschnitt aus der
Commit-Historie (`feat`/`fix`/`docs`/…, `=`-Präfix wird normalisiert), Release-Commit und
annotiertes Tag `vX.Y.Z`. CI (`.github/workflows/ci.yml`) prüft jeden Push auf `main`
gegen dasselbe Gate; `audit.yml` wöchentlich plus bei Dependency-Änderungen
(`npm audit --omit=dev --audit-level=high` + Lifecycle-Script-Gate via
`npm run audit:tree`).

## Deployment

Single-node by design (SQLite WAL, local file store). Run one process under a process
manager; terminate TLS and serve static assets at your proxy or let the server serve the
built SPA (`packages/web/dist`).

Production install (reproducible, lockfile-driven — see
[dependencies.md](./dependencies.md) for the supply-chain policy):

```bash
npm ci                 # build + test environment
npm run verify         # typecheck + lint + offline tests + web build
npm run test:release   # extended release suite (boot smoke, auth matrix,
                       #   backup round-trip, bundle hygiene) — ONLY before
                       #   a release, never in the commit flow
npm ci --omit=dev      # prune to runtime dependencies (tsx is a runtime dep)
npm start
```

For the real-model eval, add `--with-ai` to `npm run release --` (runs
`npm run e2e:ai`, costs money) or run it separately.

Minimal systemd unit:

```ini
[Unit]
Description=casecreationharness
After=network.target

[Service]
WorkingDirectory=/srv/cch
Environment=CCH_DATA_DIR=/srv/cch/data
Environment=CCH_COOKIE_SECURE=1
EnvironmentFile=-/srv/cch/cch.env
ExecStart=/usr/bin/npx tsx packages/server/src/index.ts
Restart=on-failure
# Graceful shutdown needs a moment for active agent runs.
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
```

When terminating TLS at a reverse proxy: forward `X-Forwarded-For` (login rate limiting
is per client IP), set `CCH_COOKIE_SECURE=1`, and keep `/api/`, `/ws` (WebSocket upgrade)
and `/healthz` routed to the app.

## Health & monitoring

- `GET /healthz` — unauthenticated liveness: `{ status, version, uptime_s }`. Use for
  load-balancer checks; it touches no data.
- Structured request logs (pino, JSON on stdout) with cookies/authorization redacted.
- In-app monitoring (Verwaltung → Monitoring, Auswertung): PII-free run/usage/tool-call
  aggregates from the database.
- Audit log (`audit_log` table, Verwaltung → Audit) records administrative actions and
  exports.

## Shutdown & crash behavior

`SIGTERM`/`SIGINT` trigger a graceful shutdown: stop accepting requests, close
websockets, stop the queue worker, wait up to `CCH_SHUTDOWN_GRACE_S` for active agent
runs, close the database cleanly. Runs that outlive the grace window are noted in the
log; the process exits and **crash recovery** handles them at the next boot.

On boot the server marks runs, queue jobs and items stuck in transient states
(`running`/`queued`) as `failed` — without this they would be permanently unstartable.
Failed items can simply be started again. SQLite's WAL journal keeps the database
consistent across hard crashes either way.

## Backups & restore

```bash
npm run db:backup                        # <dataDir>/backups/cch-<timestamp>.db
CCH_BACKUP_DIR=/srv/backups CCH_BACKUP_KEEP=30 npm run db:backup
```

The snapshot uses SQLite `VACUUM INTO` (consistent while the server keeps running,
including WAL content) and prunes old snapshots (default: keep 14). Snapshots contain
the full database including PII the live system may already have purged — deletion in
backups is deferred by the bounded rotation window; for definitive erasure, delete the
affected snapshots or run restore → purge → re-backup (see
[contracts/retention.md](./contracts/retention.md)). Schedule it via cron
or systemd timer. The file store (`<dataDir>/files*`) and the database live in the same
data directory — include the whole directory in your regular file backups.

**Restore:** stop the process, replace `data/cch.sqlite` (+ `-wal`/`-shm`, which you
should delete) with the snapshot, restart. Source files purged by retention are gone
by design; snapshots bring them back for the retention window they cover.

## Retention & data protection

Hourly sweeper: purges source files, chat transcripts and IFF snapshots of items that
finished more than `CCH_RETENTION_DAYS` ago (runtime-changeable in Verwaltung), plus
expired login sessions and stale finished queue jobs. Data derived from documents —
rule findings, tool-call summaries, audit free-text details, item titles — is redacted
in the same pass (personal data by proxy). Anonymized operational records (runs,
tool-call digests, usage, audit facts) are retained as tombstones. Manual deletion of
a single item is the individual-erasure path and cleans the OCR cache immediately.
The full deletion concept — data map, backup position, Art.-17 flow — lives in
[contracts/retention.md](./contracts/retention.md). Logs carry no person data
(request logging redacts cookies/auth headers; chat content never enters log lines).

## Security notes

- Passwords: scrypt with per-user salt. Sessions: DB-backed, 7-day TTL, `HttpOnly` +
  `SameSite=Strict` cookies; set `CCH_COOKIE_SECURE=1` behind TLS. Failed logins are
  rate-limited per client IP (10 per 5 minutes → 429).
- API keys (role `system`) are stored as SHA-256 hashes and shown only once at rotation;
  databases from before this change are re-hashed automatically at boot.
- All mutating browser requests require the `x-cch-request` CSRF header, which the SPA
  sets; cookie auth alone cannot mutate. Role gates: admin > teamleader > clerk; the
  clerk visibility rule (own + unassigned only) is enforced server-side.
- Admin-supplied conversion scripts run in a hardened `node:vm` sandbox (no require/
  process/network, 5 s wall clock) — but they are admin-authored code: treat admin
  accounts accordingly.
- Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  no-referrer`, `X-Frame-Options: SAMEORIGIN`; HTML responses get a restrictive CSP
  (`script-src 'self'`, no inline). Mail HTML renders in a `sandbox=""` iframe loaded
  from the endpoint directly — script-free, opaque origin, its own response CSP.
- Supply chain: lockfile-committed, `npm ci` installs, `engine-strict`, zero install
  scripts in the tree, dependency review + accepted-findings rationale in
  [dependencies.md](./dependencies.md). Re-run `npm audit` on every dependency change.
- Keep the host patched; the only outbound integrations are the configured LLM endpoint
  and (read) your mail fetcher via the system API.
