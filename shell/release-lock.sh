#!/bin/sh
set -eu

root=$1
owner=$2
case "$owner" in *[!A-Za-z0-9._-]*|'') echo 'Invalid deployment lock owner' >&2; exit 1;; esac
lock="$root/.deploy-lock"
claim="$root/.deploy-lock-claims/$owner"
if [ -L "$lock" ]; then
    [ "$(readlink "$lock")" = ".deploy-lock-claims/$owner" ] || exit 0
    [ ! -f "$lock/owner" ] || [ "$(cat "$lock/owner")" = "$owner" ] || exit 0
    rm -f "$lock"
    rm -rf "$claim"
    exit 0
fi
if [ -d "$lock" ]; then
    [ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || exit 0
    rm -rf "$lock"
fi
if [ -d "$claim" ]; then
    [ ! -f "$claim/owner" ] || [ "$(cat "$claim/owner")" = "$owner" ] || exit 0
    rm -rf "$claim"
fi
