# Deployment (Produktion)

Production stack: **PostgreSQL** database, the app server, **nginx** as the
reverse proxy in front — deployed as rootless **Podman** containers from the
repo's `Containerfile`. Only Podman is required (compose optional).

## Architecture

```
Host :8080 → nginx (proxy: uploads ≤128 MB, gzip, /ws upgrades)
                └── app (cch-app image: tsx server + SPA + OCR worker pool)
                      └── PostgreSQL 16 (cch-postgres, volume pgdata)
```

nginx proxies everything to the app: the app owns SPA fallback, security
headers and auth; nginx adds upload buffering/limits, gzip and a TLS
termination point (add a `listen 443 ssl` block + certificates — the app
stays plain HTTP inside the podman network).

## Database

Two drivers behind one async query surface (`packages/server/src/db.ts`):

- `CCH_DB_DRIVER=sqlite` (default): file-per-deployment under `CCH_DATA_DIR`,
  WAL mode. Development and demo defaults.
- `CCH_DB_DRIVER=postgres` + `CCH_DATABASE_URL=postgres://user:pass@host:5432/db`:
  production. Migrations run transactionally at boot (`db.ready()`); the
  adapter translates `?` placeholders and the SQLite `rowid` tiebreaker
  (`rowid` → `seq` identity columns on messages/agent_runs/iff_submissions).
  Integer 0/1 flags stay integers — the code compares `=== 1`.

Data migration from an existing SQLite deployment is **not** automated: fresh
production deployments are seeded via the bootstrap file (see operations.md)
or `CCH_ADMIN_PASSWORD` + Verwaltung.

## Deploy (plain Podman — no compose provider needed)

```bash
cd deploy
cp .env.example .env        # set POSTGRES_PASSWORD + CCH_ADMIN_PASSWORD
./podman-run.sh             # builds cch-app, starts postgres + app + nginx
curl http://127.0.0.1:8080/healthz
```

`podman-run.sh` is idempotent: postgres and its data volume persist across
runs, the app container is recreated on image updates (`podman build` again,
re-run). Logs: `podman logs cch-app` / `cch-nginx` / `cch-postgres`.

## Deploy (compose)

With a compose provider installed (`podman compose` delegates to
podman-compose/docker-compose):

```bash
cd deploy
cp .env.example .env && $EDITOR .env
podman compose up -d --build
```

## Database backup

- **Postgres**: `podman exec cch-postgres pg_dump -U cch cch > backup.sql`
  (restore: pipe into `psql` in a fresh container). `npm run db:backup` is
  SQLite-only and refuses to run against the postgres driver.
- **SQLite**: `npm run db:backup` (VACUUM INTO snapshots, see operations.md).

## Environment (container-specific)

| Variable             | Purpose                                                    |
| -------------------- | ---------------------------------------------------------- |
| `CCH_DB_DRIVER`      | `sqlite` (default) or `postgres`                           |
| `CCH_DATABASE_URL`   | Postgres connection string (required for postgres)         |
| `CCH_HOST`           | Set to `0.0.0.0` inside containers                         |
| `CCH_BOOTSTRAP_FILE` | First-boot state file (operations.md) — mount it read-only |

The app listens on 8080 inside the network; only nginx publishes a host port.

## Tests against Postgres

```bash
scripts/dev-postgres.sh    # throwaway rootless podman postgres on 127.0.0.1:54329
CCH_TEST_DATABASE_URL=postgres://cch:cch@127.0.0.1:54329/cch \
  npx vitest run packages/server
```

CI runs the server suite twice (SQLite job + Postgres job with a service
container).
