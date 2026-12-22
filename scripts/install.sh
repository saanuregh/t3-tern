#!/usr/bin/env sh
set -eu

REPO="${T3_TERN_REPO:-saanuregh/t3-tern}"
VERSION="${T3_TERN_VERSION:-latest}"
BIN_DIR="${T3_TERN_INSTALL_DIR:-$HOME/.local/bin}"
DATA_DIR="${T3_TERN_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/t3-tern}"

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"

case "$OS" in
  linux) OS="linux" ;;
  darwin) OS="darwin" ;;
  *)
    echo "Unsupported OS: $OS" >&2
    exit 1
    ;;
esac

case "$ARCH" in
  x86_64 | amd64) ARCH="x64" ;;
  arm64 | aarch64) ARCH="arm64" ;;
  *)
    echo "Unsupported architecture: $ARCH" >&2
    exit 1
    ;;
esac

TARGET="${OS}-${ARCH}"
ARCHIVE="t3-tern-${TARGET}.tar.gz"

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

echo "Downloading ${ARCHIVE} (${VERSION})..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"

if curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" 2>/dev/null; then
  EXPECTED="$(grep " ${ARCHIVE}\$" "${TMP_DIR}/SHA256SUMS.txt" | awk '{print $1}')"
  if [ -n "$EXPECTED" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL="$(sha256sum "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
    elif command -v shasum >/dev/null 2>&1; then
      ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
    else
      ACTUAL=""
    fi
    if [ -n "$ACTUAL" ] && [ "$ACTUAL" != "$EXPECTED" ]; then
      echo "Checksum mismatch for ${ARCHIVE}: expected ${EXPECTED}, got ${ACTUAL}" >&2
      exit 1
    fi
  fi
fi

tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}"
EXTRACTED="${TMP_DIR}/t3-tern-${TARGET}"

mkdir -p "$BIN_DIR" "$DATA_DIR"
install -m 755 "${EXTRACTED}/t3-tern" "${BIN_DIR}/t3-tern"
rm -rf "${DATA_DIR}/plugin"
cp -R "${EXTRACTED}/plugin" "${DATA_DIR}/plugin"

echo "Installed binary: ${BIN_DIR}/t3-tern"
echo "Installed plugin: ${DATA_DIR}/plugin"

if command -v tern >/dev/null 2>&1; then
  tern plugin link "${DATA_DIR}/plugin"
  echo "Linked Tern companion plugin (t3code)."
else
  echo "Note: 'tern' not found on PATH. Once installed, run:"
  echo "  tern plugin link \"${DATA_DIR}/plugin\""
fi

case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo "Add ${BIN_DIR} to your PATH to invoke 't3-tern' directly."
    ;;
esac
