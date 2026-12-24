#!/usr/bin/env bash
# E2E lab on one machine: its own Postgres and Mailpit (random host ports), the fake Stripe, and the
# production build of a worktree on APP_PORT (the fake Stripe on APP_PORT+1). It mirrors the e2e job
# in .github/workflows/tests.yml.
#
#   npm run build && tests/e2e/lab.sh <worktree> <app-port> <name> [playwright args...]
#
# Runs `npx playwright test --project=chromium <args>` against a fresh database, then removes
# everything it started, also when it is interrupted or stopped (SIGINT, SIGTERM, SIGHUP). After a
# SIGKILL only the fake Stripe stops by itself; `--down <name>` removes the rest. LAB_KEEP=1 leaves the stack up after
# a run that ends by itself (stop it with `tests/e2e/lab.sh --down <name>`); the fake Stripe still
# stops by itself once the worktree is removed. Each lab names its containers <name>-pg and
# <name>-mail and keeps its files in LAB_DIR (default: a folder under the system temp directory).
set -uo pipefail
HERE="${LAB_DIR:-${TMPDIR:-/tmp}/meetpad-e2e-lab}"
mkdir -p "$HERE"

down() {
  local name=$1
  if [ -f "$HERE/$name.pids" ]; then
    # Only the lab's own servers: a pid written down before a reboot may belong to something else now.
    local pids=()
    while read -r pid; do
      grep -qaE 'fake-stripe-server|server\.js|next-server' "/proc/$pid/cmdline" 2>/dev/null && pids+=("$pid")
    done <"$HERE/$name.pids"
    if [ ${#pids[@]} -gt 0 ]; then
      kill "${pids[@]}" 2>/dev/null
      sleep 1
      kill -9 "${pids[@]}" 2>/dev/null
    fi
    rm -f "$HERE/$name.pids"
  fi
  docker rm -f "$name-pg" "$name-mail" >/dev/null 2>&1 || true
}

if [ "${1:-}" = "--down" ]; then down "$2"; exit 0; fi

WT=$(cd "$1" && pwd) || exit 1
PORT=$2; NAME=$3; shift 3
SPORT=$((PORT + 1))
down "$NAME"
: >"$HERE/$NAME.pids"

# Whatever ends this script takes the stack with it, unless LAB_KEEP=1 and the run ended by itself.
keep=0
trap '[ "$keep" = 1 ] || down "$NAME"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

docker run -d --name "$NAME-pg" --no-healthcheck -e POSTGRES_USER=meetpad -e POSTGRES_PASSWORD=meetpad -e POSTGRES_DB=meetpad \
  -p 127.0.0.1::5432 mirror.gcr.io/library/postgres:16-alpine >/dev/null || exit 1
docker run -d --name "$NAME-mail" --no-healthcheck -p 127.0.0.1::1025 -p 127.0.0.1::8025 mirror.gcr.io/axllent/mailpit:latest >/dev/null || exit 1
PG=$(docker port "$NAME-pg" 5432/tcp | head -1 | sed 's/.*://')
SMTP=$(docker port "$NAME-mail" 1025/tcp | head -1 | sed 's/.*://')
MAILAPI=$(docker port "$NAME-mail" 8025/tcp | head -1 | sed 's/.*://')
for _ in $(seq 1 60); do docker exec "$NAME-pg" pg_isready -U meetpad -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 1

OWNER="postgres://meetpad:meetpad@127.0.0.1:$PG/meetpad"
SECRETS="$HERE/$NAME.secrets"
[ -f "$SECRETS" ] || { (umask 077; for n in AUTH_SECRET ENCRYPTION_KEY METRICS_TOKEN PLATFORM_API_TOKEN; do echo "export $n='$(openssl rand -base64 32)'"; done >"$SECRETS"); }

cat >"$HERE/$NAME.env" <<EOF
source "$SECRETS"
export DATABASE_URL='postgres://meetpad_app:meetpad_app@127.0.0.1:$PG/meetpad'
export DATABASE_OWNER_URL='$OWNER'
export E2E_DATABASE_URL='$OWNER'
export MULTI_TENANT=true E2E_MULTI_TENANT=true
export APP_URL='http://localhost:$PORT' E2E_BASE_URL='http://localhost:$PORT'
export SMTP_HOST=127.0.0.1 SMTP_PORT=$SMTP SMTP_FROM='MeetPad <no-reply@localhost>' MAILPIT_URL='http://127.0.0.1:$MAILAPI'
export WORKER_MODE=inline ALLOW_PRIVATE_NETWORK_INTEGRATIONS=true
export STRIPE_SECRET_KEY=sk_test_e2e_fake STRIPE_WEBHOOK_SECRET=whsec_e2e_fake STRIPE_API_BASE='http://localhost:$SPORT' FAKE_STRIPE_PORT=$SPORT
export SELF_SERVE_URL='http://meet.localhost:$PORT/start' PLATFORM_BASE_DOMAIN=meet.localhost
export BILLING_STRIPE_SECRET_KEY=sk_test_e2e_billing BILLING_STRIPE_WEBHOOK_SECRET=whsec_e2e_billing E2E_SELF_SERVE=true
export PORT=$PORT HOSTNAME=localhost
EOF
# shellcheck disable=SC1091
source "$HERE/$NAME.env"

cd "$WT" || exit 1
DATABASE_URL="$OWNER" node dist/cli.js migrate >"$HERE/$NAME.migrate.log" 2>&1 || { cat "$HERE/$NAME.migrate.log"; exit 1; }
docker exec "$NAME-pg" psql -U meetpad -d meetpad -c "CREATE ROLE meetpad_app LOGIN PASSWORD 'meetpad_app' NOSUPERUSER NOBYPASSRLS" >/dev/null
DATABASE_URL="$OWNER" node dist/cli.js grant-app-role meetpad_app >>"$HERE/$NAME.migrate.log" 2>&1

# One process, so the pid written down is the server's own (`npx tsx` leaves two behind when it is
# killed). It also stops by itself once this script is gone, unless the stack is to be kept.
stop_with=$$
[ "${LAB_KEEP:-}" = 1 ] && stop_with=
FAKE_STRIPE_STOP_WITH=$stop_with node --import tsx tests/e2e/fake-stripe-server.ts >"$HERE/$NAME.stripe.log" 2>&1 &
echo $! >>"$HERE/$NAME.pids"
for _ in $(seq 1 30); do curl -fs "http://localhost:$SPORT/__health" >/dev/null && break; sleep 1; done

rm -rf .next/standalone/public .next/standalone/.next/static .next/standalone/db
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/ && cp -r db .next/standalone/
(cd .next/standalone && exec node server.js >"$HERE/$NAME.server.log" 2>&1) &
echo $! >>"$HERE/$NAME.pids"
ok=0
for _ in $(seq 1 90); do curl -fs "http://localhost:$PORT/api/health/ready" >/dev/null && { ok=1; break; }; sleep 1; done
[ $ok = 1 ] || { tail -40 "$HERE/$NAME.server.log"; exit 1; }
echo "lab $NAME up: app http://localhost:$PORT, env $HERE/$NAME.env"

code=0
if [ $# -gt 0 ]; then
  npx playwright test --project=chromium "$@"
  code=$?
  echo "Public rate limit hit $(grep -c 'public.rate_limited' "$HERE/$NAME.server.log") times"
fi
if [ "${LAB_KEEP:-}" = 1 ]; then
  keep=1
  echo "kept; stop with: $0 --down $NAME"
fi
exit $code
