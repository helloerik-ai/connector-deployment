#!/bin/sh
set -eu

root=$1
target=$2
owner=$3
case "$owner" in *[!A-Za-z0-9._-]*|'') echo 'Invalid deployment lock owner' >&2; exit 1;; esac
marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
mkdir -p "$root/releases" "$root/.deploy-lock-claims"
claim="$root/.deploy-lock-claims/$owner"
lock="$root/.deploy-lock"
mkdir "$claim" || { echo 'A stale claim exists for this deployment owner' >&2; exit 1; }
printf '%s\n' "$owner" > "$claim/owner"
if ! ln -sT ".deploy-lock-claims/$owner" "$lock"; then
    rm -rf "$claim"
    echo 'Another deployment owns the environment lock' >&2
    exit 1
fi
