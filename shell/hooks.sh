#!/bin/sh

tracked_regular_hook() {
    hook=$1
    [ ! -e "$hook" ] && [ ! -L "$hook" ] && return 1
    [ -f "$hook" ] && [ ! -L "$hook" ] \
        || { echo "Optional hook must be a regular file: $hook" >&2; exit 1; }
    git ls-files --error-unmatch -- "$hook" >/dev/null 2>&1 \
        || { echo "Optional hook must be tracked by Git: $hook" >&2; exit 1; }
    return 0
}

validate_optional_hooks() {
    for hook in connector-deployment/prepare-release.sh connector-deployment/pre-rollback.sh connector-deployment/post-verify.sh; do
        if [ -e "$hook" ] || [ -L "$hook" ]; then
            tracked_regular_hook "$hook"
        fi
    done
}
