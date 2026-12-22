#!/usr/bin/env sh
set -eu

REPO_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
DEFS="$REPO_DIR/plugin/tern.d.luau"

if command -v tern >/dev/null 2>&1; then
  tern plugin types "$REPO_DIR/plugin" >/dev/null
fi

if [ ! -f "$DEFS" ]; then
  echo "check-luau: missing $DEFS (run \`tern plugin types ./plugin\` first)" >&2
  exit 1
fi

if command -v luau-lsp >/dev/null 2>&1; then
  exec luau-lsp analyze --definitions="$DEFS" --ignore="plugin/tern.d.luau" "$REPO_DIR/plugin/"
elif command -v nix >/dev/null 2>&1; then
  exec nix run nixpkgs#luau-lsp -- analyze --definitions="$DEFS" --ignore="plugin/tern.d.luau" "$REPO_DIR/plugin/"
else
  echo "check-luau: luau-lsp not installed (install luau-lsp or nix)" >&2
  exit 0
fi
