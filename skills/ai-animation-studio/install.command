#!/usr/bin/env sh
# AI Animation Studio v1.7 — macOS Finder Launcher
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec sh "$SCRIPT_DIR/install.sh" "$@"
