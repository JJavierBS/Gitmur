#!/bin/sh
# Installs or updates Gitmur from the latest GitHub release.
# usage: curl -fsSL https://raw.githubusercontent.com/JJavierBS/Gitmur/main/install.sh | sh
set -eu

RELEASES=https://github.com/JJavierBS/Gitmur/releases

say() { printf '%s\n' "$*"; }
fail() {
  printf 'gitmur: %s\n' "$*" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }
fetch() { curl --proto '=https' --tlsv1.2 -fL "$@"; }
as_root() {
  if [ "$(id -u)" = 0 ]; then
    "$@"
  elif has sudo; then
    sudo "$@"
  else
    fail "installing the package needs root, and sudo is not available"
  fi
}

# Downloads the first package in the manifest whose address ends in one of the given suffixes.
download() {
  for suffix in "$@"; do
    url=$(grep -oE "$RELEASES/download/[A-Za-z0-9._/%+-]+" "$tmp/latest.json" | grep -E "$suffix\$" | head -n 1) || true
    if [ -n "$url" ]; then
      file=$tmp/$(basename "$url")
      say "Downloading $(basename "$url")"
      fetch --progress-bar -o "$file" "$url" || fail "could not download $url"
      return
    fi
  done
  fail "the latest release has no package for this system: $RELEASES"
}

install_linux() {
  [ "$(uname -m)" = x86_64 ] || fail "there are only x86_64 packages for Linux; build it from source on $(uname -m)"
  if has apt-get; then
    download '\.deb'
    as_root apt-get install -y "$file"
  elif has dnf; then
    download '\.rpm'
    as_root dnf install -y "$file"
  elif has zypper; then
    download '\.rpm'
    as_root zypper --non-interactive install --allow-unsigned-rpm "$file"
  else
    download '\.AppImage'
    bin=$HOME/.local/bin
    mkdir -p "$bin"
    chmod +x "$file"
    mv -f "$file" "$bin/gitmur"
    case ":$PATH:" in *":$bin:"*) ;; *) say "Add $bin to your PATH to start it by name." ;; esac
  fi
  say "Gitmur is installed. Start it from your applications or with: gitmur"
}

install_macos() {
  case $(uname -m) in
    arm64) download 'aarch64\.app\.tar\.gz' ;;
    *) download 'x64\.app\.tar\.gz' 'x86_64\.app\.tar\.gz' ;;
  esac
  apps=/Applications
  [ -w "$apps" ] || apps=$HOME/Applications
  mkdir -p "$apps" "$tmp/app"
  tar -xzf "$file" -C "$tmp/app"
  [ -d "$tmp/app/Gitmur.app" ] || fail "the download does not contain Gitmur.app"
  rm -rf "$apps/Gitmur.app"
  mv "$tmp/app/Gitmur.app" "$apps/"
  say "Gitmur is installed in $apps. Start it with: open -a Gitmur"
}

# Everything runs from here, so a download cut halfway does nothing.
main() {
  has curl || fail "curl is needed"
  has git || say "Gitmur needs git 2.38 or newer, which is not installed yet."
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM
  # apt reads the package as its own user.
  chmod 755 "$tmp"
  fetch -sS -o "$tmp/latest.json" "$RELEASES/latest/download/latest.json" ||
    fail "could not read the latest release. See $RELEASES"
  case $(uname -s) in
    Linux) install_linux ;;
    Darwin) install_macos ;;
    *) fail "only macOS and Linux are supported" ;;
  esac
}

main
