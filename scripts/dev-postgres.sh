#!/usr/bin/env bash
# Development helper: starts a throwaway PostgreSQL for running the server
# test suite against the postgres driver (only podman required, rootless):
#
#   scripts/dev-postgres.sh
#   CCH_TEST_DATABASE_URL=postgres://cch:cch@127.0.0.1:54329/cch \
#     npx vitest run packages/server
#
# The container is named and kept between runs; `scripts/dev-postgres.sh stop`
# removes it.
set -euo pipefail

NAME="cch-pg-dev"
PORT="${CCH_PG_DEV_PORT:-54329}"

case "${1:-up}" in
  up)
    podman container exists "$NAME" && { echo "$NAME läuft bereits"; exit 0; }
    podman run -d --name "$NAME" \
      -e POSTGRES_USER=cch -e POSTGRES_PASSWORD=cch -e POSTGRES_DB=cch \
      -p "127.0.0.1:$PORT:5432" \
      docker.io/library/postgres:16-alpine >/dev/null
    echo "warte auf postgres …"
    for _ in $(seq 1 30); do
      if podman exec "$NAME" pg_isready -U cch >/dev/null 2>&1; then
        echo "bereit: CCH_TEST_DATABASE_URL=postgres://cch:cch@127.0.0.1:$PORT/cch"
        exit 0
      fi
      sleep 1
    done
    echo "postgres wurde nicht rechtzeitig bereit" >&2
    exit 1
    ;;
  stop)
    podman rm -f "$NAME" >/dev/null
    echo "$NAME entfernt"
    ;;
  *)
    echo "usage: $0 [up|stop]" >&2
    exit 1
    ;;
esac
