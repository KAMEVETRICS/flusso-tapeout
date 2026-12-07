#!/usr/bin/env bash
# Checks a running deployment. Every line reports OK or FAIL; the exit code is 1 if any check failed.
set -uo pipefail

APP_DIR="${APP_DIR:-/opt/flusso}"
ENV_FILE="${ENV_FILE:-/etc/flusso/flusso.env}"
APP_USER="${APP_USER:-flusso}"
NODE_TS=(node --experimental-strip-types --no-warnings --import ./tests/resolve-ts.mjs)

if [[ ! -r "$ENV_FILE" ]]; then
  echo "Cannot read production environment file: $ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

failed=0
ok() { echo "OK   $1"; }
fail() { echo "FAIL $1"; failed=1; }
as_app() { (cd "$APP_DIR" && runuser -u "$APP_USER" --preserve-environment -- "$@"); }

# 1. The web app answers /api/health as ready (it may take a few seconds after a restart).
ready=""
output=""
for _attempt in $(seq 1 20); do
  if output=$(node "$APP_DIR/scripts/verify-deployment.mjs" 2>&1); then
    ready="yes"
    break
  fi
  sleep 1
done
if [[ -n "$ready" ]]; then ok "/api/health reports ready"; else fail "/api/health is not ready: $output"; fi

# 2. The MCP server refuses a request without an API key.
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' --data '{}' "http://127.0.0.1:${MCP_PORT:-3108}/mcp" || true)
if [[ "$code" == "401" ]]; then ok "/mcp returns 401 without a key"; else fail "/mcp returned $code without a key"; fi

# 3. Every service is running.
for unit in flusso-engine.service flusso-worker.service flusso-mcp.service flusso-ops.timer; do
  if systemctl is-active --quiet "$unit"; then ok "$unit is active"; else fail "$unit is not active"; fi
done

# 4. Zetaris can read each of the evidence agent's tables. This changes nothing: zetaris:explore would
# rewrite a tracked file, and update-vps.sh stops when there are local changes.
if as_app "${NODE_TS[@]}" scripts/check-zetaris.ts >/tmp/flusso-zetaris-check.log 2>&1; then
  ok "Zetaris reads the evidence agent's tables"
else
  fail "Zetaris check failed (see /tmp/flusso-zetaris-check.log)"
fi

# 5. OKX's x402 facilitator accepts the key and settles USD₮0 on X Layer.
if [[ "${PAYMENTS_MODE:-x402}" == "x402" ]]; then
  if as_app "${NODE_TS[@]}" scripts/check-okx-facilitator.ts >/tmp/flusso-okx-check.log 2>&1; then
    ok "OKX x402 facilitator check passes"
  else
    fail "OKX x402 facilitator check failed (see /tmp/flusso-okx-check.log)"
  fi
fi

exit "$failed"
