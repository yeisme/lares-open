#!/bin/sh
# One-line POSIX installer for lares-node (darwin/linux, arm64/amd64).
# Strictly verifies SHA-256 against SHA256SUMS.txt before extracting or installing.
set -eu

REPO="${LARES_REPO:-yeisme/lares}"
VERSION="${LARES_VERSION:-}"
INSTALL_DIR="${LARES_INSTALL_DIR:-$HOME/.local/bin}"

usage() {
  cat <<'EOF'
Usage: install-node.sh [--version <vX.Y.Z|X.Y.Z>] [--install-dir <dir>] [--repo <owner/repo>]

Environment variables:
  LARES_VERSION      Release version or tag (defaults to latest GitHub release)
  LARES_INSTALL_DIR  Destination directory (default: $HOME/.local/bin)
  LARES_REPO         GitHub owner/repo (default: yeisme/lares)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || { echo "Missing value for --version" >&2; exit 2; }
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    --install-dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --install-dir" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#--install-dir=}"
      shift
      ;;
    --repo)
      [ "$#" -ge 2 ] || { echo "Missing value for --repo" >&2; exit 2; }
      REPO="$2"
      shift 2
      ;;
    --repo=*)
      REPO="${1#--repo=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

detect_os() {
  raw_os="$(uname -s)"
  case "$raw_os" in
    Darwin|darwin) echo "darwin" ;;
    Linux|linux) echo "linux" ;;
    *)
      echo "Unsupported OS: $raw_os (supported: darwin, linux)" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  raw_arch="$(uname -m)"
  case "$raw_arch" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64) echo "amd64" ;;
    *)
      echo "Unsupported architecture: $raw_arch (supported: arm64, amd64)" >&2
      exit 1
      ;;
  esac
}

fetch_to() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 1 "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "Either curl or wget is required to download release artifacts." >&2
    exit 1
  fi
}

resolve_latest_tag() {
  latest_url="https://github.com/${REPO}/releases/latest"
  if command -v curl >/dev/null 2>&1; then
    effective="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$latest_url" 2>/dev/null || true)"
    case "$effective" in
      */releases/tag/*)
        tag="${effective##*/}"
        if [ -n "$tag" ]; then
          echo "$tag"
          return 0
        fi
        ;;
    esac
  fi

  api_json="$(mktemp)"
  if fetch_to "https://api.github.com/repos/${REPO}/releases/latest" "$api_json" 2>/dev/null; then
    tag="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$api_json" | head -n 1)"
    rm -f "$api_json"
    if [ -n "$tag" ]; then
      echo "$tag"
      return 0
    fi
  else
    rm -f "$api_json"
  fi

  echo "Failed to resolve latest release tag for ${REPO}. Pass --version or set LARES_VERSION." >&2
  exit 1
}

compute_sha256() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  else
    echo "Either sha256sum or shasum is required to verify artifact integrity." >&2
    exit 1
  fi
}

OS="$(detect_os)"
ARCH="$(detect_arch)"

if [ -z "$VERSION" ]; then
  TAG="$(resolve_latest_tag)"
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
fi

ARCHIVE="lares-node-${OS}-${ARCH}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMPDIR_WORK="$(mktemp -d 2>/dev/null || mktemp -d -t lares-node-install)"
cleanup() {
  rm -rf "$TMPDIR_WORK"
}
trap cleanup EXIT INT TERM

ARCHIVE_PATH="${TMPDIR_WORK}/${ARCHIVE}"
SUMS_PATH="${TMPDIR_WORK}/SHA256SUMS.txt"

echo "Downloading ${ARCHIVE} (${TAG}) from ${REPO}..."
fetch_to "${BASE_URL}/${ARCHIVE}" "$ARCHIVE_PATH"
fetch_to "${BASE_URL}/SHA256SUMS.txt" "$SUMS_PATH"

EXPECTED_SHA="$(awk -v target="$ARCHIVE" '
  {
    hash = tolower($1)
    file = $2
    sub(/^\*/, "", file)
    n = split(file, parts, "/")
    base = parts[n]
    if (base == target) {
      print hash
      exit
    }
  }
' "$SUMS_PATH")"

case "$EXPECTED_SHA" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f])
    ;;
  *)
    echo "Checksum entry missing or invalid in SHA256SUMS.txt for ${ARCHIVE}" >&2
    exit 1
    ;;
esac

ACTUAL_SHA="$(compute_sha256 "$ARCHIVE_PATH")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "SHA-256 verification failed for ${ARCHIVE}!" >&2
  echo "  expected: ${EXPECTED_SHA}" >&2
  echo "  actual:   ${ACTUAL_SHA}" >&2
  exit 1
fi
echo "SHA-256 verified: ${ACTUAL_SHA}"

EXTRACT_DIR="${TMPDIR_WORK}/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR"

SRC_BIN="${EXTRACT_DIR}/lares-node-${OS}-${ARCH}"
if [ ! -f "$SRC_BIN" ] && [ -f "${EXTRACT_DIR}/lares-node" ]; then
  SRC_BIN="${EXTRACT_DIR}/lares-node"
fi
if [ ! -f "$SRC_BIN" ]; then
  echo "Extracted archive did not contain lares-node binary." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
STAGED_BIN="${INSTALL_DIR}/.lares-node.tmp.$$"
TARGET_BIN="${INSTALL_DIR}/lares-node"
cp "$SRC_BIN" "$STAGED_BIN"
chmod +x "$STAGED_BIN"
mv -f "$STAGED_BIN" "$TARGET_BIN"

echo "Installed lares-node to ${TARGET_BIN}"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo "Note: ${INSTALL_DIR} is not in your PATH. Add it via:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac

"$TARGET_BIN" version
