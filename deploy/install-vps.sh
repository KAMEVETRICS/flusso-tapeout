#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/flusso"
APP_USER="flusso"
APP_GROUP="flusso"
APP_HOME="/home/flusso"
CONFIG_DIR="/etc/flusso"
ENV_FILE="$CONFIG_DIR/flusso.env"
UNITS=(flusso-engine.service flusso-worker.service flusso-mcp.service flusso-ops.service flusso-ops.timer)

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this installer as root." >&2
  exit 1
fi

if [[ ! -f "$APP_DIR/package.json" ]]; then
  echo "Unpack the release to $APP_DIR before running this installer (see deploy/README.md)." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js and npm are required." >&2
  exit 1
fi

# The worker, MCP server and ops job run TypeScript directly with --experimental-strip-types.
node -e '
const [major] = process.versions.node.split(".").map(Number);
if (major < 24) {
  console.error("Node.js 24 or newer is required. Found " + process.versions.node + ".");
  process.exit(1);
}
'

if ! getent group "$APP_GROUP" >/dev/null 2>&1; then
  groupadd --system "$APP_GROUP"
fi
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$APP_HOME" \
    --shell /bin/bash --gid "$APP_GROUP" "$APP_USER"
fi

install -d -o root -g "$APP_GROUP" -m 0750 "$CONFIG_DIR"
if [[ ! -f "$ENV_FILE" ]]; then
  install -o root -g "$APP_GROUP" -m 0640 \
    "$APP_DIR/deploy/env.production.example" "$ENV_FILE"
  echo "Created $ENV_FILE."
  echo "Fill it in (see deploy/README.md), then run this installer again."
  exit 2
fi
if grep -q $'\r' "$ENV_FILE"; then
  echo "$ENV_FILE has Windows line endings, which would put a CR at the end of every value. Fix it with: sudo sed -i 's/\r$//' $ENV_FILE" >&2
  exit 1
fi
chown root:"$APP_GROUP" "$ENV_FILE"
chmod 0640 "$ENV_FILE"

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

required=(
  OPENROUTER_API_KEY FIRECRAWL_API_KEY DATABASE_URL SECOND_MODEL
  PUBLIC_BASE_URL PUBLIC_HOSTNAME
  OPERATOR_PRIVATE_KEY FLUSSO_PROCESSOR FLUSSO_PROCESSOR_NUMBER KEEPER_FACTORY
  ZETARIS_REST_URL ZETARIS_API_KEY
)
if [[ "${PAYMENTS_MODE:-x402}" == "x402" ]]; then
  required+=(OKX_API_KEY OKX_SECRET_KEY OKX_PASSPHRASE)
fi
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "$name is missing from $ENV_FILE." >&2
    exit 1
  fi
done
if [[ "${PAYMENTS_MODE:-x402}" == "fake" ]]; then
  echo "PAYMENTS_MODE=fake is refused in production: fake payments would start real campaigns." >&2
  exit 1
fi
if [[ "$(echo "${SAMPLE_MODE:-}" | tr '[:upper:]' '[:lower:]' | xargs)" == "true" ]]; then
  echo "SAMPLE_MODE=true is refused in production: paid campaigns would replay a recorded agent run." >&2
  exit 1
fi

chown -R "$APP_USER:$APP_GROUP" "$APP_DIR"

runuser -u "$APP_USER" -- npm --prefix "$APP_DIR" ci
runuser -u "$APP_USER" -- npm --prefix "$APP_DIR" run build

for unit in "${UNITS[@]}"; do
  install -o root -g root -m 0644 "$APP_DIR/deploy/systemd/$unit" "/etc/systemd/system/$unit"
done

chmod 0755 \
  "$APP_DIR/deploy/install-vps.sh" \
  "$APP_DIR/deploy/update-vps.sh" \
  "$APP_DIR/deploy/smoke-test.sh"

systemctl daemon-reload
systemctl enable --now flusso-engine.service flusso-worker.service flusso-mcp.service flusso-ops.timer

# Caddy terminates TLS for PUBLIC_HOSTNAME and proxies to the app and the MCP server.
if command -v caddy >/dev/null 2>&1; then
  sed "s/__PUBLIC_HOSTNAME__/${PUBLIC_HOSTNAME}/" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile
  systemctl reload caddy || systemctl restart caddy
else
  echo "Caddy is not installed. Install it (https://caddyserver.com/docs/install), then run this installer again to serve https://${PUBLIC_HOSTNAME}." >&2
fi

APP_DIR="$APP_DIR" ENV_FILE="$ENV_FILE" bash "$APP_DIR/deploy/smoke-test.sh"

echo "Flusso is running at ${PUBLIC_BASE_URL}."
