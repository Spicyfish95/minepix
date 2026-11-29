#!/usr/bin/env bash
set -euo pipefail

files=${1:?Usage: sync-aur-package.sh <package-directory>}
author=$(git show -s --format=%an HEAD)
email=$(git show -s --format=%ae HEAD)
checkout=$(mktemp -d)
trap 'rm -rf -- "$checkout"' EXIT

version() {
  awk '$1 == "pkgver" { ver=$3 } $1 == "pkgrel" { rel=$3 } END { print ver "-" rel }' "$1"
}

git -c init.defaultBranch=master clone ssh://aur@aur.archlinux.org/minepix-bin.git "$checkout"
next=$(version "$files/.SRCINFO")
if [[ -f "$checkout/.SRCINFO" ]]; then
  current=$(version "$checkout/.SRCINFO")
  if [[ "$current" == "$next" ]]; then
    cmp "$files/PKGBUILD" "$checkout/PKGBUILD"
    cmp "$files/.SRCINFO" "$checkout/.SRCINFO"
    exit
  fi
  if [[ $(printf '%s\n' "$current" "$next" | sort -V | tail -n 1) != "$next" ]]; then
    echo "AUR already has a newer version: $current" >&2
    exit 1
  fi
fi

cp "$files/PKGBUILD" "$files/.SRCINFO" "$checkout/"
git -C "$checkout" add -- PKGBUILD .SRCINFO
git -C "$checkout" -c user.name="$author" -c user.email="$email" commit -m "Update minepix-bin to $next"
git -C "$checkout" push origin HEAD:refs/heads/master
