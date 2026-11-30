#!/bin/sh
set -eu
. "$CONNECTOR_DEPLOYMENT_SHELL/hooks.sh"

validate_optional_hooks
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to create a commit artifact from a dirty worktree' >&2; exit 1; }
commit=$(git rev-parse HEAD)
case "$commit" in *[!0-9a-f]*|'') echo 'Artifact commit must be a full lowercase Git SHA' >&2; exit 1;; esac
[ "${#commit}" -eq 40 ] || { echo 'Artifact commit must be a full Git SHA' >&2; exit 1; }
[ -f dist/build-commit ] && [ "$(tr -d '\n' < dist/build-commit)" = "$commit" ] \
    || { echo 'Built provenance does not match the artifact commit' >&2; exit 1; }
[ -f dist/connector-manifest.json ] || { echo 'Built manifest is missing' >&2; exit 1; }

mkdir -p artifacts
archive="artifacts/connector-$commit.tgz"
staging=$(mktemp -d "${TMPDIR:-/tmp}/connector-artifact.XXXXXX")
trap 'rm -rf "$staging"' EXIT HUP INT TERM
mkdir -p "$staging/dist" "$staging/connector-deployment"
cp package.json pnpm-lock.yaml "$staging/"
cp "$CONNECTOR_DEPLOYMENT_SHELL/post-deploy.sh" "$staging/connector-deployment/"
cp -R dist/src "$staging/dist/src"
cp dist/build-commit dist/connector-manifest.json "$staging/dist/"
if tracked_regular_hook connector-deployment/prepare-release.sh; then
    cp connector-deployment/prepare-release.sh "$staging/connector-deployment/"
fi
find "$staging" -type f -exec touch -t 200001010000 {} +
(
    cd "$staging"
    find package.json pnpm-lock.yaml connector-deployment dist -type f -print \
        | LC_ALL=C sort \
        | tar --format=ustar --owner=0 --group=0 --numeric-owner -cf - -T -
) | gzip -n > "$archive"
(cd artifacts && shasum -a 256 "connector-$commit.tgz" > "connector-$commit.tgz.sha256")
printf '%s\n' "$archive"
