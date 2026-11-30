#!/bin/sh
set -eu
set +x
. "$CONNECTOR_DEPLOYMENT_SHELL/public-verification.sh"
. "$CONNECTOR_DEPLOYMENT_SHELL/hooks.sh"
. "$CONNECTOR_DEPLOYMENT_SHELL/operation.sh"

descriptor=${1:-}
[ "$#" -eq 0 ] || shift
if [ "${1:-}" = -- ]; then
    shift
fi
[ -n "$descriptor" ] && [ "$#" -eq 1 ] || { echo 'Usage: connector-deployment rollback <descriptor> [--] <full-commit-sha>' >&2; exit 1; }
commit=$1
case "$commit" in *[!0-9a-f]*|'') echo 'Rollback requires a full lowercase Git SHA' >&2; exit 1;; esac
[ "${#commit}" -eq 40 ] || { echo 'Rollback requires a full Git SHA' >&2; exit 1; }
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to roll back from a dirty worktree' >&2; exit 1; }
validate_optional_hooks
node "$CONNECTOR_DEPLOYMENT_CLI" validate-environment "$descriptor" --deployed
environment=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).environment" "$descriptor")
[ "$environment" = dev ] || { echo 'This command rolls back only dev' >&2; exit 1; }
host=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).deployHost" "$descriptor")
root=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).remoteRoot" "$descriptor")
pod=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).podName" "$descriptor")
origin=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).connectorOrigin" "$descriptor")
target=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).targetIdentifier" "$descriptor")
lock_owner=$(new_lock_owner "rollback-$commit") || exit 1
if tracked_regular_hook connector-deployment/pre-rollback.sh; then
    sh connector-deployment/pre-rollback.sh "$descriptor" "$commit"
fi

ssh "$host" sudo sh -s -- "$root" "$target" "$pod" "$commit" "$lock_owner" <<'REMOTE'
set -eu
root=$1; target=$2; pod=$3; commit=$4; owner=$5; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
sudo podman exec "$pod" sh -c '[ "${HOST:-}" = "0.0.0.0" ]' || { echo 'Live pod HOST must be 0.0.0.0 before rollback' >&2; exit 1; }
release="$root/releases/$commit"
[ -d "$release" ] && [ -f "$release/.artifact.tgz" ] && [ -f "$release/.artifact.sha256" ] && [ -f "$release/.ready" ] \
    && [ -f "$release/dist/build-commit" ] && [ "$(tr -d '\n' < "$release/dist/build-commit")" = "$commit" ] \
    && [ -f "$release/dist/connector-manifest.json" ] || { echo 'Requested commit is not a complete installed release' >&2; exit 1; }
[ "$(sha256sum "$release/.artifact.tgz" | cut -d ' ' -f 1)" = "$(cat "$release/.artifact.sha256")" ] || { echo 'Requested commit release failed its artifact digest check' >&2; exit 1; }
REMOTE
lock_cleanup_intent=1
install_lock_cleanup_traps
ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" < "$CONNECTOR_DEPLOYMENT_SHELL/acquire-lock.sh"
record_rollback_target() {
    ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" <<'REMOTE'
set -eu
root=$1; target=$2; owner=$3; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Rollback lock ownership was lost' >&2; exit 1; }
previous=$(cat "$lock/previous"); commit=${previous#releases/}
[ "$previous" = "releases/$commit" ] && [ "${#commit}" -eq 40 ] || { echo 'Invalid previous release identity' >&2; exit 1; }
case "$commit" in *[!0-9a-f]*) echo 'Invalid previous release identity' >&2; exit 1;; esac
printf '%s\n' "$commit" > "$root/rollback-target.next"
mv -Tf "$root/rollback-target.next" "$root/rollback-target"
REMOTE
}
expected_manifest=$(ssh "$host" sudo cat "$root/releases/$commit/dist/connector-manifest.json") || { echo 'Requested commit has no retained manifest' >&2; exit 1; }

if ! ssh "$host" sudo sh -s -- "$root" "$pod" "$target" "$commit" "$lock_owner" <<'REMOTE'
set -eu
root=$1; pod=$2; target=$3; commit=$4; owner=$5; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
sudo podman exec "$pod" sh -c '[ "${HOST:-}" = "0.0.0.0" ]' || { echo 'Live pod HOST must be 0.0.0.0 before rollback switch' >&2; exit 1; }
release="$root/releases/$commit"; release_link="releases/$commit"; old=''
[ ! -L "$root/current" ] || old=$(readlink "$root/current")
printf '%s\n' "$old" > "$lock/previous"
touch "$lock/switch-intent"
ln -sfn "$release_link" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
sudo podman restart "$pod" >/dev/null
REMOTE
then
    echo 'Remote rollback phase failed; restoring the preceding release if current was switched' >&2
    restore_previous_release rollback 0 "$commit" 1 || true
    exit 1
fi

attempt=0
while [ "$attempt" -lt 20 ]; do
    if verify_public "$origin" "$commit" "$expected_manifest"; then
        if ! tracked_regular_hook connector-deployment/post-verify.sh || sh connector-deployment/post-verify.sh "$origin" "$commit"; then
            if ! record_rollback_target; then
                echo 'Could not record the rollback target; restoring the preceding release' >&2
                restore_previous_release rollback 0 "$commit" || true
                exit 1
            fi
            echo "Rolled dev back to $commit"
            exit 0
        fi
        echo 'Post-verification hook refused the rollback' >&2
        break
    fi
    attempt=$((attempt + 1)); sleep 3
done

echo 'Rollback verification failed; restoring the release that preceded it' >&2
restore_previous_release rollback 0 "$commit" || true
exit 1
