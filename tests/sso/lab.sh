#!/usr/bin/env bash
# Single sign-on against a real identity provider: starts PostgreSQL and Keycloak (configured from
# dev/keycloak/meetpad-realm.json) in containers, runs the production build of MeetPad with an OIDC
# provider and the clock shim (tests/sso/clock.mjs), and runs the Playwright suite in tests/sso.
# With SSO_LAB_IDP=authentik it starts authentik instead (dev/authentik/meetpad-blueprint.yaml)
# and runs tests/sso/authentik.spec.ts.
#
#   npm run build && tests/sso/lab.sh [playwright args...]
#   npm run build && SSO_LAB_IDP=authentik tests/sso/lab.sh
#
# Needs Docker, openssl, python3 and Playwright's Chromium. Containers are named
# "${SSO_LAB_NAME:-meetpad-sso}-*" and removed on exit; ports are free ones picked at start unless
# SSO_LAB_APP_PORT / SSO_LAB_IDP_PORT / SSO_LAB_DB_PORT are set. Keycloak serves HTTPS with a
# certificate made here (MeetPad's production build refuses an http OIDC issuer).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

NAME="${SSO_LAB_NAME:-meetpad-sso}"
export SSO_LAB_IDP="${SSO_LAB_IDP:-keycloak}"
KEYCLOAK_IMAGE="${SSO_LAB_KEYCLOAK_IMAGE:-quay.io/keycloak/keycloak:26.8.2}"
AUTHENTIK_IMAGE="${SSO_LAB_AUTHENTIK_IMAGE:-ghcr.io/goauthentik/server:2026.8.6}"
POSTGRES_IMAGE="${SSO_LAB_POSTGRES_IMAGE:-postgres:16-alpine}"
free_port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }
APP_PORT="${SSO_LAB_APP_PORT:-$(free_port)}"
IDP_PORT="${SSO_LAB_IDP_PORT:-$(free_port)}"
DB_PORT="${SSO_LAB_DB_PORT:-$(free_port)}"

[ -f .next/standalone/server.js ] || { echo "No production build: run npm run build first." >&2; exit 1; }

WORK="$(mktemp -d)"
APP_PID=""
cleanup() {
  status=$?
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
  if [ "$status" -ne 0 ]; then
    echo "--- app log (tail) ---" >&2; tail -n 80 "$WORK/app.log" 2>/dev/null >&2 || true
    echo "--- $SSO_LAB_IDP log (tail) ---" >&2; docker logs --tail 40 "$NAME-idp" >&2 2>&1 || true
  fi
  if [ -z "${SSO_LAB_KEEP:-}" ]; then
    docker rm -f "$NAME-db" "$NAME-idp" "$NAME-idp-worker" >/dev/null 2>&1 || true
    docker network rm "$NAME" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

# Throwaway secrets for this run only.
rand() { openssl rand -hex "$1"; }
export APP_URL="http://localhost:$APP_PORT"
export SSO_LAB_IDP_URL="https://localhost:$IDP_PORT"
export SSO_LAB_PASSWORD="Lab-$(rand 8)"
export SSO_LAB_IDP_ADMIN_PASSWORD="$(rand 16)"
OIDC_SECRET="$(rand 24)"
DB_PASSWORD="$(rand 12)"
export E2E_DATABASE_URL="postgres://meetpad:$DB_PASSWORD@localhost:$DB_PORT/meetpad"
export SSO_LAB_CLOCK_FILE="$WORK/clock-offset"
: > "$SSO_LAB_CLOCK_FILE"

# The certificate's folder is readable by the identity provider's user in its container, whatever
# the uid running this script (mktemp's folder is private to it).
CERTS="$WORK/certs"
mkdir -m 755 "$CERTS"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout "$CERTS/idp.key" -out "$CERTS/idp.crt" 2>/dev/null
chmod 644 "$CERTS/idp.key" "$CERTS/idp.crt"
# The app and the test runner trust the lab's identity provider certificate.
export NODE_EXTRA_CA_CERTS="$CERTS/idp.crt"

docker rm -f "$NAME-db" "$NAME-idp" "$NAME-idp-worker" >/dev/null 2>&1 || true
docker network rm "$NAME" >/dev/null 2>&1 || true
docker network create "$NAME" >/dev/null
docker run -d --name "$NAME-db" --network "$NAME" -p "127.0.0.1:$DB_PORT:5432" \
  -e POSTGRES_USER=meetpad -e POSTGRES_PASSWORD="$DB_PASSWORD" -e POSTGRES_DB=meetpad "$POSTGRES_IMAGE" >/dev/null

wait_for() { # url, seconds[, container that must keep running]
  for _ in $(seq 1 "$2"); do
    curl -fsk -o /dev/null "$1" && return 0
    if [ -n "${3:-}" ] && [ "$(docker inspect -f '{{.State.Running}}' "$3" 2>/dev/null)" != true ]; then
      echo "$3 stopped before $1 answered" >&2; return 1
    fi
    sleep 1
  done
  echo "Timed out waiting for $1" >&2; return 1
}
for _ in $(seq 1 30); do docker exec "$NAME-db" pg_isready -U meetpad >/dev/null 2>&1 && break; sleep 1; done

IDP_ENV=(-e MEETPAD_URL="$APP_URL" -e MEETPAD_OIDC_SECRET="$OIDC_SECRET" -e MEETPAD_LAB_PASSWORD="$SSO_LAB_PASSWORD")
if [ "$SSO_LAB_IDP" = keycloak ]; then
  export SSO_LAB_REALM="meetpad"
  OIDC_ISSUER="$SSO_LAB_IDP_URL/realms/$SSO_LAB_REALM" OIDC_NAME=Keycloak
  docker run -d --name "$NAME-idp" -p "127.0.0.1:$IDP_PORT:8443" "${IDP_ENV[@]}" \
    -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD="$SSO_LAB_IDP_ADMIN_PASSWORD" \
    -v "$ROOT/dev/keycloak:/opt/keycloak/data/import:ro" -v "$CERTS:/opt/keycloak/conf/lab:ro" \
    "$KEYCLOAK_IMAGE" start-dev --import-realm --http-enabled=false \
    --https-certificate-file=/opt/keycloak/conf/lab/idp.crt --https-certificate-key-file=/opt/keycloak/conf/lab/idp.key >/dev/null
  wait_for "$OIDC_ISSUER/.well-known/openid-configuration" 180 "$NAME-idp"
elif [ "$SSO_LAB_IDP" = authentik ]; then
  # authentik keeps its data in its own database on the lab's PostgreSQL, and serves HTTPS with a
  # certificate it makes itself: the app and the test runner skip verifying it (lab only).
  export SSO_LAB_SAML_PROVIDER_ID="saml-0a0000000001"
  OIDC_ISSUER="$SSO_LAB_IDP_URL/application/o/meetpad/" OIDC_NAME=authentik
  export NODE_TLS_REJECT_UNAUTHORIZED=0
  docker exec "$NAME-db" psql -q -U meetpad -c "CREATE DATABASE authentik" >/dev/null
  AK_ENV=("${IDP_ENV[@]}" -e MEETPAD_SAML_PROVIDER_ID="$SSO_LAB_SAML_PROVIDER_ID"
    -e AUTHENTIK_SECRET_KEY="$(rand 32)" -e AUTHENTIK_BOOTSTRAP_PASSWORD="$SSO_LAB_IDP_ADMIN_PASSWORD"
    -e AUTHENTIK_POSTGRESQL__HOST="$NAME-db" -e AUTHENTIK_POSTGRESQL__NAME=authentik
    -e AUTHENTIK_POSTGRESQL__USER=meetpad -e AUTHENTIK_POSTGRESQL__PASSWORD="$DB_PASSWORD"
    -v "$ROOT/dev/authentik/meetpad-blueprint.yaml:/blueprints/custom/meetpad.yaml:ro")
  docker run -d --name "$NAME-idp" --network "$NAME" -p "127.0.0.1:$IDP_PORT:9443" "${AK_ENV[@]}" "$AUTHENTIK_IMAGE" server >/dev/null
  docker run -d --name "$NAME-idp-worker" --network "$NAME" "${AK_ENV[@]}" "$AUTHENTIK_IMAGE" worker >/dev/null
  # Answers once the worker has applied the blueprint.
  wait_for "$OIDC_ISSUER.well-known/openid-configuration" 420 "$NAME-idp"
else
  echo "SSO_LAB_IDP must be keycloak or authentik" >&2; exit 1
fi

# The production server as CI runs it (see .github/workflows/ci.yml, job e2e).
cp -r public .next/standalone/ && mkdir -p .next/standalone/.next && cp -r .next/static .next/standalone/.next/ && cp -r db .next/standalone/
(
  cd .next/standalone
  export PORT="$APP_PORT" HOSTNAME=127.0.0.1 NODE_ENV=production
  export DATABASE_URL="$E2E_DATABASE_URL" AUTH_SECRET="$(rand 32)" ENCRYPTION_KEY="$(openssl rand -base64 32)"
  export SMTP_HOST=localhost SMTP_PORT=1025 SMTP_FROM="MeetPad <no-reply@localhost>" WORKER_MODE=inline
  export OIDC_ISSUER OIDC_CLIENT_ID=meetpad OIDC_CLIENT_SECRET="$OIDC_SECRET" OIDC_NAME
  export NODE_OPTIONS="--import=$ROOT/tests/sso/clock.mjs"
  exec node server.js
) > "$WORK/app.log" 2>&1 &
APP_PID=$!
wait_for "$APP_URL/api/health/ready" 120

echo "SSO lab: app $APP_URL, $SSO_LAB_IDP $SSO_LAB_IDP_URL (admin password in \$SSO_LAB_IDP_ADMIN_PASSWORD)"
npx playwright test -c playwright.sso.config.ts "$@"
