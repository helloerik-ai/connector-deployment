#!/bin/sh

new_lock_owner() {
    prefix=$1
    nonce=''
    if ! nonce=$(node -e "process.stdout.write(require('node:crypto').randomBytes(16).toString('hex'))"); then
        echo 'Failed to generate a deployment lock nonce' >&2
        return 1
    fi
    case "$nonce" in *[!0-9a-f]*|'') echo 'Generated deployment lock nonce is invalid' >&2; return 1;; esac
    [ "${#nonce}" -eq 32 ] || { echo 'Generated deployment lock nonce is invalid' >&2; return 1; }
    printf '%s-%s\n' "$prefix" "$nonce"
}

install_lock_cleanup_traps() {
    trap release_lock_on_exit EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
}

release_owned_lock() {
    ssh "$host" sudo sh -s -- "$root" "$lock_owner" < "$CONNECTOR_DEPLOYMENT_SHELL/release-lock.sh"
}

release_lock_on_exit() {
    status=$?
    trap - EXIT HUP INT TERM
    if [ "${lock_cleanup_intent:-0}" -eq 1 ] && ! release_owned_lock; then
        echo 'WARNING: failed to release the owned deployment lock; the remote lock may be stale' >&2
        [ "$status" -ne 0 ] || status=1
    fi
    exit "$status"
}

restore_previous_release() {
    operation=$1
    remove_created=$2
    failed_commit=$3
    allow_no_switch=${4:-0}
    restore_status=0
    previous=$(ssh "$host" sudo sh -s -- "$root" "$pod" "$target" "$lock_owner" "$failed_commit" "$remove_created" < "$CONNECTOR_DEPLOYMENT_SHELL/restore-release.sh") || restore_status=$?
    if [ "$restore_status" -eq 3 ] && [ "$allow_no_switch" -eq 1 ]; then
        echo "$operation failed before switching current; no restoration was needed" >&2
        return 0
    fi
    if [ "$restore_status" -ne 0 ]; then
        echo "$operation restoration failed; the selected release was not reported as restored" >&2
        return 1
    fi
    if [ -z "$previous" ]; then
        echo "$operation failed; current was removed because no previous release exists" >&2
        return 0
    fi
    if ! previous_manifest=$(ssh "$host" sudo cat "$root/releases/$previous/dist/connector-manifest.json"); then
        echo "$operation restoration failed; the previous release has no retained manifest" >&2
        return 1
    fi
    attempt=0
    while [ "$attempt" -lt 20 ]; do
        if verify_public "$origin" "$previous" "$previous_manifest"; then
            echo "Restored dev to $previous after $operation failure" >&2
            return 0
        fi
        attempt=$((attempt + 1)); sleep 3
    done
    echo "$operation restoration failed; the previous release did not verify publicly" >&2
    return 1
}
