# Erik Connector Deployment

`@helloerik-ai/connector-deployment` is the versioned CLI for validating, building, packaging, deploying, and rolling back Erik connectors. It is a public Git-installed package, marked private to prevent npm publication. Node 24.15 or newer and pnpm 10.17.1 are required.

## Installation

Pin a reviewed full commit. Never install a branch, tag, or floating range:

```json
{
  "devDependencies": {
    "@helloerik-ai/connector-deployment": "git+https://github.com/helloerik-ai/connector-deployment.git#<full-commit-sha>"
  }
}
```

The connector installs its own Git-pinned `@helloerik-ai/connector-runtime`. Deployment uses that consumer-installed runtime only for manifest parsing; this package has no runtime coupling to connector application code.

Consumer scripts normally map directly to the CLI:

```json
{
  "scripts": {
    "clean": "connector-deployment clean",
    "validate:manifest": "connector-deployment validate-manifest",
    "validate:environment": "connector-deployment validate-environment",
    "validate:environments": "connector-deployment validate-environments",
    "build": "pnpm clean && tsc && connector-deployment write-build-provenance && connector-deployment write-build-manifest",
    "deploy:dev": "connector-deployment deploy environments/dev.json",
    "rollback:dev": "connector-deployment rollback environments/dev.json"
  }
}
```

The package owns and ships every shell file used by these commands. Consumers must not copy package scripts locally.

## Commands

| Command | Contract |
|---|---|
| `clean` | Removes consumer `dist` and `artifacts`. |
| `validate-manifest` | Parses `dist/connector-manifest.json` with the consumer-installed connector runtime. |
| `validate-environment <descriptor> [--deployed]` | Validates one public descriptor and optionally applies deployment refusals. |
| `validate-environments` | Validates local, Dev, and Production descriptor identity and naming. |
| `write-build-provenance` | Writes `dist/build-commit` from clean Git metadata. Only local builds may use `development`. |
| `write-build-manifest` | Imports the already compiled `dist/src/manifest.js` and writes `dist/connector-manifest.json`. |
| `artifact` | Creates a deterministic commit-addressed archive and SHA-256 file from a clean connector worktree. |
| `deploy <dev-descriptor>` | Verifies, packages, and deploys a task-branch commit to Dev with target, lock, digest, release, restoration, and exact public checks. |
| `rollback <dev-descriptor> <commit>` | Selects a complete immutable Dev release and restores the preceding release if verification fails. |
| `secret-scan` | Refuses common committed secret forms and non-example environment files, reporting filenames without matching secret lines. |

The connector build must compile `src` before `write-build-manifest`. A typical verification sequence validates the generated manifest after build:

```sh
pnpm check
pnpm test
pnpm validate:environments
pnpm build
pnpm validate:manifest
```

## Extension Hooks

Hooks are optional, additive, tracked regular files. Symlinks and untracked files are refused before use.

| Hook | Behavior |
|---|---|
| `connector-deployment/prepare-release.sh` | Included in the artifact. Runs after required files are checked and frozen production dependencies are installed without scripts, but before `.ready` is written. |
| `connector-deployment/pre-rollback.sh` | Runs locally before any rollback SSH or network operation. It may only inspect and refuse. |
| `connector-deployment/post-verify.sh` | Runs only after exact common public verification. Failure follows the same automatic restoration path as common verification failure. It receives public origin and commit. |

Hooks cannot replace required file checks, dependency installation, exact health `buildCommit`, byte-equal manifest verification, lock ownership, digest checks, or restoration verification. Descriptors remain unchanged.

## Environment Boundaries

Descriptors are connector-owned public metadata. The descriptor target is authoritative and is checked independently against the remote `target-id`. Dev requires the exact API, connector domain, target, pod, remote root, and `HOST` conventions. Production names remain unqualified and use `https://api.helloerik.ai`.

A connector may declare an optional `deploymentBlockedReason` as a non-empty trimmed string. Structural validation accepts the declaration, while deployed validation refuses locally with that exact reason before any SSH or other network activity. Remove the field only after the connector-specific provisioning or compatibility block has been resolved.

`deploy` and `rollback` operate on Dev only. Production remains outside this CLI: deploy a clean connector `main` through the connector site's configured Velumi GitHub source, then independently verify public health and the exact manifest. This package never installs secrets, changes DNS, provisions pods, or deploys Production.

## Deployment Guarantees

Dev deployment refuses `main`, dirty source, descriptor placeholders, remote target mismatch, invalid live `HOST`, an occupied or lost lock, a changed artifact digest for an existing commit, incomplete releases, and public identity mismatch. It runs the connector's full `pnpm verify`, creates deterministic commit-addressed content, uses mount-relative `current` links, and retains the lock through public verification. Each operation uses a locally generated cryptographically random lock nonce. Lock cleanup is armed before acquisition, removes only a matching owned lock, and turns an otherwise successful operation into failure with a stale-lock warning if the release connection fails.

Preparation, restart, exact public verification, or post-verification hook failure enters one restoration path. It selects the exact recorded relative release, restarts it, and verifies its retained manifest and exact public commit before reporting restoration. With no preceding release it removes `current` and requires restart success. A newly created failed release is removed only after it is no longer selected. Restoration failures are reported as failures rather than claimed as successful restoration. Rollback independently checks release completeness and the retained artifact digest and uses the same restoration guarantees.

## Package Verification

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
n exec 24.15.0 npm pack --dry-run --json
```

The compiled [`dist/`](dist/) directory is committed so a Git installation has an immediately runnable binary. Package contents are restricted by [`package.json`](package.json) to compiled code, package-owned shell machinery, and this README.
