#!/usr/bin/env bash
# Packs the working tree into a release tarball for the VPS, without Git history. It takes the files
# Git tracks or would track (so .gitignore applies: no .env.local, .next, node_modules or logs),
# skips every env file except the two templates, and turns Windows line endings into Unix ones
# (bash and systemd refuse CRLF). Run it from Git Bash or any POSIX shell:
#
#   bash deploy/pack-release.sh            # writes flusso-release.tar.gz in the repository root
#   bash deploy/pack-release.sh out.tar.gz
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$root/flusso-release.tar.gz}"
case "$out" in /* | [A-Za-z]:*) ;; *) out="$PWD/$out" ;; esac

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/flusso"
list="$stage/files"

cd "$root"
git ls-files -c -o --exclude-standard -z | while IFS= read -r -d '' file; do
  [[ -e "$file" ]] || continue # deleted from the working tree but still tracked
  case "$file" in
    .env.example | deploy/env.production.example) ;;
    .env | .env.* | */.env | */.env.* | *.pem | *.key | flusso-release*.tar.gz)
      echo "skipped $file" >&2
      continue
      ;;
  esac
  printf '%s\0' "$file"
done >"$list"

tar --null -T "$list" -cf - | tar -xf - -C "$stage/flusso"

# Text files lose their CRs: grep -I lists text files only, so images and fonts stay as they are.
# The check below counts CR bytes with tr: Git for Windows' grep can't be trusted to see them.
(cd "$stage/flusso" && find . -type f -print0 | xargs -0 grep -IlZ "" | xargs -0 -r sed -i 's/\r$//') || true

leaked="$(cd "$stage/flusso" && find . -type f \( -name '.env' -o -name '.env.*' -o -name '*.pem' -o -name '*.key' \) ! -name '.env.example')"
if [[ -n "$leaked" ]]; then
  echo "Refusing to pack env or key files: $leaked" >&2
  exit 1
fi
crlf="$(cd "$stage/flusso" && find deploy scripts mcp -type f | while IFS= read -r file; do
  [[ "$(tr -cd '\r' <"$file" | wc -c)" -eq 0 ]] || echo "$file"
done)"
if [[ -n "$crlf" ]]; then
  echo "Still has Windows line endings: $crlf" >&2
  exit 1
fi

tar -czf "$out" -C "$stage" flusso
echo "Packed $(tr -cd '\0' <"$list" | wc -c) files into $out"
