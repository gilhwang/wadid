#!/bin/sh
# Install the latest wadid release (Linux x64) into ~/.local/bin, or $WADID_INSTALL_DIR.
set -eu

repo="gilhwang/wadid"
dir="${WADID_INSTALL_DIR:-$HOME/.local/bin}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset="wadid-linux-x64" ;;
  *) echo "wadid: only Linux x64 is supported for now" >&2; exit 1 ;;
esac

url="https://github.com/$repo/releases/latest/download/$asset"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $url"
curl -fsSL "$url" -o "$tmp/$asset"
curl -fsSL "$url.sha256" -o "$tmp/$asset.sha256"
(cd "$tmp" && sha256sum -c "$asset.sha256" >/dev/null)

mkdir -p "$dir"
install -m 755 "$tmp/$asset" "$dir/wadid"
echo "Installed $dir/wadid"
case ":$PATH:" in *":$dir:"*) ;; *) echo "Add $dir to your PATH." ;; esac
