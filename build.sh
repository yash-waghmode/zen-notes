#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TAURI_DIR="$ROOT_DIR/src-tauri"
BIN_NAME="zen-notes"

MODE="release"
INSTALL=false

for arg in "$@"; do
  case "$arg" in
    --bundle)
      MODE="bundle"
      ;;
    --install)
      INSTALL=true
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./build.sh [OPTIONS]

Options:
  --bundle    Build Linux packages (.deb / .AppImage) via cargo-tauri
  --install   Install binary, .desktop entry, and SVG icon to ~/.local
  -h, --help  Show this help message
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: cargo is not installed or not in PATH." >&2
  exit 1
fi

echo "==> Building Zen Notes ($MODE)..."
if [[ "$MODE" == "bundle" ]]; then
  if ! cargo tauri --version >/dev/null 2>&1; then
    echo "Error: cargo-tauri is required for --bundle (e.g. cargo install tauri-cli)." >&2
    exit 1
  fi
  (cd "$TAURI_DIR" && cargo tauri build)
else
  (cd "$TAURI_DIR" && cargo build --release)
fi

BIN_PATH="$TAURI_DIR/target/release/$BIN_NAME"
if [[ -f "$BIN_PATH" ]]; then
  echo "==> Release binary ready: $BIN_PATH"
fi

if [[ "$INSTALL" == true ]]; then
  PREFIX_BIN="${HOME}/.local/bin"
  PREFIX_APPS="${HOME}/.local/share/applications"
  PREFIX_ICONS="${HOME}/.local/share/icons/hicolor/scalable/apps"

  mkdir -p "$PREFIX_BIN" "$PREFIX_APPS" "$PREFIX_ICONS"
  install -m 755 "$BIN_PATH" "$PREFIX_BIN/$BIN_NAME"
  install -m 644 "$ROOT_DIR/packaging/linux/zen-notes.desktop" "$PREFIX_APPS/zen-notes.desktop"
  install -m 644 "$ROOT_DIR/src-tauri/icons/icon.svg" "$PREFIX_ICONS/zen-notes.svg"

  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$PREFIX_APPS" >/dev/null 2>&1 || true
  fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
  fi

  echo "==> Installed to:"
  echo "    Binary:  $PREFIX_BIN/$BIN_NAME"
  echo "    Desktop: $PREFIX_APPS/zen-notes.desktop"
  echo "    Icon:    $PREFIX_ICONS/zen-notes.svg"
fi
