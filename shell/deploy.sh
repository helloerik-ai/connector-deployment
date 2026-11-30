#!/bin/sh
set -eu
set +x
. "$CONNECTOR_DEPLOYMENT_SHELL/public-verification.sh"
. "$CONNECTOR_DEPLOYMENT_SHELL/hooks.sh"
. "$CONNECTOR_DEPLOYMENT_SHELL/operation.sh"

descriptor=${1:-}
[ -n "$descriptor" ] || { echo 'Usage: connector-deployment deploy <descriptor>' >&2; exit 1; }
[ "$(git branch --show-current)" != main ] || { echo 'Dev deployment must come from a task branch' >&2; exit 1; }
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to deploy a dirty worktree' >&2; exit 1; }
validate_optional_hooks
node "$CONNECTOR_DEPLOYMENT_CLI" validate-environment "$descriptor" --deployed
environment=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).environment" "$descriptor")
[ "$environment" = dev ] || { echo 'This command deploys only to dev' >&2; exit 1; }
host=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).deployHost" "$descriptor")
root=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).remoteRoot" "$descriptor")
pod=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).podName" "$descriptor")
origin=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).connectorOrigin" "$descriptor")
target=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).targetIdentifier" "$descriptor")
commit=$(git rev-parse HEAD)
lock_owner=$(new_lock_owner "deploy-$commit") || exit 1

ssh "$host" sudo sh -s -- "$root" "$target" "$pod" <<'REMOTE'
set -eu
root=$1; target=$2; pod=$3
marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
sudo podman exec "$pod" sh -c '[ "${HOST:-}" = "0.0.0.0" ]' || { echo 'Live pod HOST must be 0.0.0.0 before deployment' >&2; exit 1; }
REMOTE

pnpm verify
artifact=$(node "$CONNECTOR_DEPLOYMENT_CLI" artifact)
checksum="$artifact.sha256"
remote_artifact="/tmp/connector-$commit.tgz"
remote_checksum="$remote_artifact.sha256"

lock_cleanup_intent=1
install_lock_cleanup_traps
ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" < "$CONNECTOR_DEPLOYMENT_SHELL/acquire-lock.sh"
record_rollback_target() {
    ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" <<'REMOTE'
set -eu
root=$1; target=$2; owner=$3; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
previous=$(cat "$lock/previous"); current=$(readlink "$root/current")
[ "$previous" != "$current" ] || exit 0
if [ -n "$previous" ]; then
    commit=${previous#releases/}
    [ "$previous" = "releases/$commit" ] && [ "${#commit}" -eq 40 ] || { echo 'Invalid previous release identity' >&2; exit 1; }
    case "$commit" in *[!0-9a-f]*) echo 'Invalid previous release identity' >&2; exit 1;; esac
    printf '%s\n' "$commit" > "$root/rollback-target.next"
    mv -Tf "$root/rollback-target.next" "$root/rollback-target"
else
    rm -f "$root/rollback-target"
fi
REMOTE
}

scp -q "$artifact" "$checksum" "$host:/tmp/"
if ! ssh "$host" sudo sh -s -- "$root" "$pod" "$target" "$commit" "$lock_owner" "$remote_artifact" "$remote_checksum" <<'REMOTE'
set -eu
root=$1; pod=$2; target=$3; commit=$4; owner=$5; artifact=$6; checksum=$7
lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
cleanup_upload() { rm -f "$artifact" "$checksum"; }
trap cleanup_upload EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
sudo podman exec "$pod" sh -c '[ "${HOST:-}" = "0.0.0.0" ]' || { echo 'Live pod HOST must be 0.0.0.0 before deployment' >&2; exit 1; }
(cd /tmp && sha256sum -c "$(basename "$checksum")") >/dev/null
incoming_digest=$(sha256sum "$artifact" | cut -d ' ' -f 1)
releases="$root/releases"; release="$releases/$commit"; release_link="releases/$commit"; created=0
if [ -e "$release" ]; then
    [ -d "$release" ] && [ -f "$release/.artifact.tgz" ] && [ -f "$release/.artifact.sha256" ] && [ -f "$release/.ready" ] \
        && [ -f "$release/dist/build-commit" ] && [ "$(tr -d '\n' < "$release/dist/build-commit")" = "$commit" ] \
        && [ -f "$release/dist/connector-manifest.json" ] || { echo 'Existing commit release is incomplete' >&2; exit 1; }
    installed_digest=$(sha256sum "$release/.artifact.tgz" | cut -d ' ' -f 1)
    recorded_digest=$(cat "$release/.artifact.sha256")
    [ "$installed_digest" = "$recorded_digest" ] && [ "$installed_digest" = "$incoming_digest" ] || { echo 'Existing commit release has a different artifact digest' >&2; exit 1; }
else
    staging=$(mktemp -d "$releases/.$commit.XXXXXX")
    cleanup_upload() { if [ -n "${staging:-}" ]; then rm -rf "$staging"; fi; rm -f "$artifact" "$checksum"; }
    tar -xzf "$artifact" -C "$staging"
    cp "$artifact" "$staging/.artifact.tgz"
    printf '%s\n' "$incoming_digest" > "$staging/.artifact.sha256"
    [ "$(tr -d '\n' < "$staging/dist/build-commit")" = "$commit" ] || { echo 'Artifact build provenance does not match its commit' >&2; exit 1; }
    chown -R 1000:1000 "$staging"
    mv "$staging" "$release"
    staging=''; created=1
fi
if [ -d "$root/current" ] && [ ! -L "$root/current" ]; then
    rmdir "$root/current" || { echo 'Refusing to replace a non-empty current release directory' >&2; exit 1; }
fi
old=''; [ ! -L "$root/current" ] || old=$(readlink "$root/current")
printf '%s\n' "$old" > "$lock/previous"
printf '%s\n' "$created" > "$lock/created"
touch "$lock/switch-intent"
ln -sfn "$release_link" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
sudo podman exec "$pod" sh /app/current/connector-deployment/post-deploy.sh
sudo podman restart "$pod" >/dev/null
REMOTE
then
    echo 'Remote deployment phase failed; restoring the previous release if current was switched' >&2
    restore_previous_release deployment 1 "$commit" 1 || true
    exit 1
fi

if ! local_manifest=$(cat dist/connector-manifest.json); then
    echo 'Built manifest became unavailable after switching current; restoring the previous release' >&2
    restore_previous_release deployment 1 "$commit" || true
    exit 1
fi
attempt=0
while [ "$attempt" -lt 20 ]; do
    if verify_public "$origin" "$commit" "$local_manifest"; then
        if ! tracked_regular_hook connector-deployment/post-verify.sh || sh connector-deployment/post-verify.sh "$origin" "$commit"; then
            if ! record_rollback_target; then
                echo 'Could not record the deployment rollback target; restoring the previous release' >&2
                restore_previous_release deployment 1 "$commit" || true
                exit 1
            fi
            echo "Deployed commit $commit to dev"
            exit 0
        fi
        echo 'Post-verification hook refused the deployment' >&2
        break
    fi
    attempt=$((attempt + 1)); sleep 3
done

echo 'Deployment verification failed; restoring the previous release' >&2
restore_previous_release deployment 1 "$commit" || true
exit 1
