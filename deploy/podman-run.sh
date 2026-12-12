#!/usr/bin/env bash
# Plain-podman deployment (no compose provider needed):
#
#   cd deploy && ./podman-run.sh
#
# Builds the app image, then runs postgres + app + nginx on a shared
# rootless podman network. Configuration via deploy/.env (sourced).
set -euo pipefail
cd "$(dirname "$0")"

# shellcheck disable=SC1091
[ -f .env ] && . .env

POSTGRES_USER="${POSTGRES_USER:-cch}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in deploy/.env}"
POSTGRES_DB="${POSTGRES_DB:-cch}"
CCH_HTTP_PORT="${CCH_HTTP_PORT:-8080}"
CCH_ADMIN_PASSWORD="${CCH_ADMIN_PASSWORD:-}"
NETWORK="${NETWORK:-cch-net}"

echo ">> building app image"
podman build -t app ..

echo ">> network"
podman network exists "$NETWORK" || podman network create "$NETWORK"

if podman container exists postgres; then
  echo ">> starting existing postgres"
  podman start postgres >/dev/null
else
  echo ">> running postgres"
  podman run -d --name postgres \
    --network "$NETWORK" \
    -e "POSTGRES_USER=$POSTGRES_USER" \
    -e "POSTGRES_PASSWORD=$POSTGRES_PASSWORD" \
    -e "POSTGRES_DB=$POSTGRES_DB" \
    -v cch-pgdata:/var/lib/postgresql/data \
    --health-cmd "pg_isready -U $POSTGRES_USER -d $POSTGRES_DB" \
    --health-interval 5s \
    docker.io/library/postgres:16-alpine
fi

echo ">> waiting for postgres"
for _ in $(seq 1 30); do
  state="$(podman inspect --format '{{.State.Health.Status}}' postgres 2>/dev/null || echo starting)"
  [ "$state" = "healthy" ] && break
  sleep 1
done
[ "${state:-}" = "healthy" ] || { echo "postgres never became healthy" >&2; exit 1; }

if podman container exists app; then
  echo ">> recreating app"
  podman rm -f app >/dev/null
fi
echo ">> running app"
podman run -d --name app \
  --network "$NETWORK" \
  -e "CCH_DB_DRIVER=postgres" \
  -e "CCH_DATABASE_URL=postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@postgres:5432/$POSTGRES_DB" \
  -e "CCH_ADMIN_PASSWORD=$CCH_ADMIN_PASSWORD" \
  -e "CCH_HOST=0.0.0.0" \
  -v appdata:/data \
  app

if podman container exists nginx; then
  echo ">> recreating nginx"
  podman rm -f nginx >/dev/null
fi
echo ">> running nginx on :$CCH_HTTP_PORT"
podman run -d --name nginx \
  --network "$NETWORK" \
  -p "$CCH_HTTP_PORT:8080" \
  -v "$PWD/nginx.conf:/etc/nginx/nginx.conf:ro" \
  docker.io/library/nginx:1.27-alpine

echo ">> waiting for the app behind nginx"
for _ in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$CCH_HTTP_PORT/healthz" 2>/dev/null || echo 000)"
  [ "$code" = "200" ] && { echo "up: http://127.0.0.1:$CCH_HTTP_PORT  (healthz 200)"; exit 0; }
  sleep 1
done
echo "app did not come up — podman logs app" >&2
exit 1
