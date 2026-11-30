# Connector Deployment Repository Instructions

This repository owns the shared connector deployment CLI and its package-owned shell machinery. Keep connector-specific provider behavior outside this package.

## Boundaries

1. Preserve current connector-template validation, provenance, artifact, Dev deployment, rollback, and exact public verification behavior unless a task explicitly changes it.
2. Keep Production deployment outside the CLI. Production uses a clean connector `main` and the connector site's configured Velumi GitHub source.
3. Keep `@helloerik-ai/connector-runtime` out of runtime deployment behavior. Manifest validation must resolve the connector's installed peer.
4. Do not accept environment values, user input, or platform settings as build provenance. Only clean Git metadata can identify a deployable build.
5. Never log or package secret values. Environment descriptors contain setting names and public deployment identity only.
6. Optional hooks are additive refusals or preparation steps. They must never bypass common file, install, target, lock, digest, provenance, public verification, or restoration checks.

## Package Changes

Node 24.15 or newer and pnpm 10.17.1 are required. TypeScript is strict NodeNext. Keep [`dist/`](dist/) committed and keep every shell file required at runtime in the package `files` list.

Before handover, run:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
n exec 24.15.0 npm pack --dry-run --json
```

Do not publish to npm. Consumers install a reviewed full Git commit. Do not commit or push when the task instruction prohibits it.
