#!/usr/bin/env sh
# AI Animation Studio v1.7 — Smart Installer Bootstrap (Linux / macOS)
# Safe POSIX shell launcher. Never invokes sudo or unverified remote scripts.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INSTALLER_JS="$SCRIPT_DIR/scripts/installer.js"

if [ ! -f "$INSTALLER_JS" ]; then
  printf '%s\n' "Error: installer script not found at: $INSTALLER_JS" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  printf '\n%s\n' "AI ANIMATION STUDIO — Smart Installer v1.7"
  printf '%s\n\n' "Node.js 22 or newer is required to run the Smart Installer."
  printf '%s\n' "Install Node.js 22 LTS from the official website:"
  printf '%s\n' "  https://nodejs.org/"
  printf '\n%s\n' "After installing Node.js, re-run this script:"
  printf '  %s\n\n' "\"$0\" $*"
  exit 1
fi

NODE_MAJOR=$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || printf '0')
if [ "$NODE_MAJOR" -lt 22 ]; then
  NODE_VER=$(node -v 2>/dev/null || printf 'unknown')
  printf '\n%s\n' "AI ANIMATION STUDIO — Smart Installer v1.7"
  printf 'Found Node.js %s, but Node.js 22+ is required.\n' "$NODE_VER" >&2
  printf '%s\n' "Please upgrade from https://nodejs.org/ and re-run this installer." >&2
  exit 1
fi

exec node "$INSTALLER_JS" "$@"
