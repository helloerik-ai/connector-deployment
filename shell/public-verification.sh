#!/bin/sh

public_commit() {
    public_origin=$1
    health=$(curl --fail --silent --show-error "$public_origin/health") || return 1
    [ "$(printf '%s' "$health" | node -p "JSON.parse(require('fs').readFileSync(0)).status")" = ready ] || return 1
    printf '%s' "$health" | node -p "JSON.parse(require('fs').readFileSync(0)).buildCommit"
}

verify_public() {
    public_origin=$1
    expected_commit=$2
    expected_manifest=$3
    [ "$(public_commit "$public_origin" 2>/dev/null || true)" = "$expected_commit" ] || return 1
    [ "$(curl --fail --silent --show-error "$public_origin/.well-known/erik-connector.json" 2>/dev/null || true)" = "$expected_manifest" ]
}
