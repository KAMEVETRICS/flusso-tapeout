#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/flusso"
APP_USER="flusso"
APP_GROUP="flusso"
ENV_FILE="/etc/flusso/flusso.env"
UNITS=(flusso-engine.service flusso-worker.service flusso-mcp.service flusso-ops.service flusso-ops.timer)

# Units installed by the retired OKX marketplace integration.
LEGACY_UNITS=(
  flusso-a2a-health.timer
  flusso-a2a-health.service
  flusso-recovery.timer
  flusso-recovery.service
  flusso-a2a.service
)

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this updater as root." >&2
  exit 1
fi

if grep -q $'\r' "$ENV_FILE"; then
  echo "$ENV_FILE has Windows line endings, which would put a CR at the end of every value. Fix it with: sudo sed -i 's/\r$//' $ENV_FILE" >&2
  exit 1
fi

# A release tarball from deploy/pack-release.sh replaces the code; a Git clone pulls instead.
release="${1:-}"
if [[ -n "$release" ]]; then
  if [[ ! -f "$release" ]]; then
    echo "No release file at $release." >&2
    exit 1
  fi
  if [[ "${FLUSSO_UPDATE_REEXEC:-0}" != "1" ]]; then
    staging="$(mktemp -d)"
    tar -xzf "$release" -C "$staging"
    if [[ ! -f "$staging/flusso/package.json" ]]; then
      echo "$release is not a Flusso release (no flusso/package.json inside)." >&2
      rm -rf "$staging"
      exit 1
    fi
    # Replace the code; keep the installed dependencies, the build output and local engine state.
    rsync -a --delete --exclude /node_modules/ --exclude /.next/ --exclude /.flusso/ "$staging/flusso/" "$APP_DIR/"
    rm -rf "$staging"
    chown -R "$APP_USER:$APP_GROUP" "$APP_DIR"
    # Run the new release's own updater for the remaining steps.
    exec env FLUSSO_UPDATE_REEXEC=1 bash "$APP_DIR/deploy/update-vps.sh" "$release"
  fi
elif [[ -d "$APP_DIR/.git" ]]; then
  if [[ -n "$(runuser -u "$APP_USER" -- git -C "$APP_DIR" status --porcelain)" ]]; then
    echo "The VPS worktree has local changes. Commit or remove them before updating." >&2
    exit 1
  fi

  previous_revision="$(runuser -u "$APP_USER" -- git -C "$APP_DIR" rev-parse HEAD)"
  runuser -u "$APP_USER" -- git -C "$APP_DIR" pull --ff-only
  current_revision="$(runuser -u "$APP_USER" -- git -C "$APP_DIR" rev-parse HEAD)"

  if [[ "$previous_revision" != "$current_revision" && "${FLUSSO_UPDATE_REEXEC:-0}" != "1" ]]; then
    exec env FLUSSO_UPDATE_REEXEC=1 bash "$APP_DIR/deploy/update-vps.sh"
  fi
else
  echo "Usage: sudo bash $APP_DIR/deploy/update-vps.sh /path/to/flusso-release.tar.gz" >&2
  exit 1
fi

runuser -u "$APP_USER" -- npm --prefix "$APP_DIR" ci
runuser -u "$APP_USER" -- npm --prefix "$APP_DIR" run build

for unit in "${LEGACY_UNITS[@]}"; do
  if [[ -f "/etc/systemd/system/$unit" ]]; then
    systemctl disable --now "$unit" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$unit"
    echo "Retired legacy unit $unit."
  fi
done

for unit in "${UNITS[@]}"; do
  install -o root -g root -m 0644 "$APP_DIR/deploy/systemd/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
# The worker stops after the order in hand (SIGINT), then restarts on the new code.
systemctl restart flusso-engine.service flusso-mcp.service flusso-worker.service
systemctl enable --now flusso-ops.timer

if command -v caddy >/dev/null 2>&1; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  sed "s/__PUBLIC_HOSTNAME__/${PUBLIC_HOSTNAME}/" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
fi

APP_DIR="$APP_DIR" ENV_FILE="$ENV_FILE" bash "$APP_DIR/deploy/smoke-test.sh"

echo "Deployment updated successfully."
