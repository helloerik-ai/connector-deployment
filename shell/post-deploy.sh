#!/bin/sh
set -eu

test -f dist/src/start.js
test -f dist/build-commit
test -f dist/connector-manifest.json
corepack pnpm install --frozen-lockfile --prod --ignore-scripts
if [ -f connector-deployment/prepare-release.sh ]; then
    [ ! -L connector-deployment/prepare-release.sh ] || { echo 'Prepare hook must be a regular file' >&2; exit 1; }
    sh connector-deployment/prepare-release.sh
fi
touch .ready
