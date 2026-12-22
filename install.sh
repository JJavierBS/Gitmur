#!/bin/sh
# Installs or updates Gitmur from the latest GitHub release.
set -eu

fail() {
  echo "gitmur: $*" >&2
  exit 1
}

# Everything runs from here, so a download cut halfway does nothing.
main() {
  releases=https://github.com/JJavierBS/Gitmur/releases
  case "$(uname -s) $(uname -m)" in
    "Linux x86_64")
      if command -v apt-get >/dev/null; then package='\.deb'
      elif command -v dnf >/dev/null; then package='\.rpm'
      else package='\.AppImage'; fi ;;
    "Darwin arm64") package='aarch64\.app\.tar\.gz' ;;
    "Darwin x86_64") package='x64\.app\.tar\.gz' ;;
    *) fail "there is no package for $(uname -s) $(uname -m)" ;;
  esac

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  # apt reads the package as its own user.
  chmod 755 "$tmp"

  curl -fsSL -o "$tmp/latest.json" "$releases/latest/download/latest.json" || fail "could not read $releases"
  url=$(grep -oE "$releases/download/[^\"]+$package\"" "$tmp/latest.json" | head -n 1 | tr -d '"')
  [ -n "$url" ] || fail "the latest release has no package for this system: $releases"
  file=$tmp/$(basename "$url")
  curl -fL --progress-bar -o "$file" "$url"

  case $file in
    *.deb) sudo apt-get install -y "$file" ;;
    *.rpm) sudo dnf install -y "$file" ;;
    *.AppImage)
      mkdir -p "$HOME/.local/bin"
      chmod +x "$file"
      mv -f "$file" "$HOME/.local/bin/gitmur" ;;
    *)
      tar -xzf "$file" -C "$tmp"
      rm -rf /Applications/Gitmur.app
      mv "$tmp/Gitmur.app" /Applications/ ;;
  esac
  echo "Gitmur is installed."
}

main
