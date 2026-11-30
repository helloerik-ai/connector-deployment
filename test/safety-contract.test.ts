import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('deployment retains target, worktree, HOST, digest, lock, immutable release, and restoration refusals', async () => {
    const script = await readFile('shell/deploy.sh', 'utf8');
    const acquisition = await readFile('shell/acquire-lock.sh', 'utf8');
    for (const contract of [
        'Dev deployment must come from a task branch', 'Refusing to deploy a dirty worktree',
        'Remote target identity does not match descriptor', 'HOST must be 0.0.0.0', 'pnpm verify',
        'Deployment lock ownership was lost',
        'Existing commit release is incomplete', 'different artifact digest', 'release_link="releases/$commit"',
        'Deployment verification failed; restoring the previous release', 'Remote deployment phase failed',
        'Could not record the deployment rollback target', 'restore_previous_release deployment 1 "$commit"',
    ]) assert.ok(script.includes(contract), contract);
    assert.match(acquisition, /Another deployment owns the environment lock/);
    assert.equal(script.match(/restore_previous_release deployment 1 "\$commit"/g)?.length, 4);
});

test('rollback retains completeness, digest, lock, verification, and restoration refusals', async () => {
    const script = await readFile('shell/rollback.sh', 'utf8');
    const acquisition = await readFile('shell/acquire-lock.sh', 'utf8');
    for (const contract of [
        'pre-rollback.sh', 'before rollback switch', 'not a complete installed release', 'artifact digest check',
        'Refusing to roll back from a dirty worktree', 'lock ownership was lost',
        'Rollback verification failed; restoring the release that preceded it', 'Remote rollback phase failed',
        'Could not record the rollback target', 'restore_previous_release rollback 0 "$commit"',
    ]) assert.ok(script.includes(contract), contract);
    assert.match(acquisition, /Another deployment owns the environment lock/);
    assert.equal(script.match(/restore_previous_release rollback 0 "\$commit"/g)?.length, 3);
});

test('shell contract mutation matrix detects removal of embedded remote safety checks', async () => {
    const deploy = await readFile('shell/deploy.sh', 'utf8');
    const rollback = await readFile('shell/rollback.sh', 'utf8');
    const publicVerification = await readFile('shell/public-verification.sh', 'utf8');
    const postDeploy = await readFile('shell/post-deploy.sh', 'utf8');
    const contracts = [
        { name: 'target marker', text: deploy, required: '[ "$(cat "$marker")" = "$target" ]' },
        { name: 'deploy lock ownership', text: deploy, required: '[ "$(cat "$lock/owner")" = "$owner" ]' },
        { name: 'rollback lock ownership', text: rollback, required: '[ "$(cat "$lock/owner")" = "$owner" ]' },
        { name: 'exact public commit', text: publicVerification, required: '= "$expected_commit"' },
        { name: 'exact public manifest', text: publicVerification, required: '= "$expected_manifest"' },
        { name: 'deploy verification before hook', text: deploy, required: 'verify_public "$origin" "$commit" "$local_manifest"' },
        { name: 'rollback verification before hook', text: rollback, required: 'verify_public "$origin" "$commit" "$expected_manifest"' },
        { name: 'prepare hook after install', text: postDeploy, required: 'corepack pnpm install --frozen-lockfile --prod --ignore-scripts' },
    ];
    const assertContracts = (values: typeof contracts): void => {
        for (const contract of values) assert.ok(contract.text.includes(contract.required), contract.name);
    };
    assertContracts(contracts);
    for (const weakened of contracts) {
        const mutation = contracts.map(contract => contract === weakened ? { ...contract, text: contract.text.split(contract.required).join('') } : contract);
        assert.throws(() => assertContracts(mutation), new RegExp(weakened.name));
    }
    assert.ok(postDeploy.indexOf('corepack pnpm install --frozen-lockfile --prod --ignore-scripts') < postDeploy.indexOf('prepare-release.sh'));
    assert.ok(deploy.indexOf('verify_public "$origin" "$commit" "$local_manifest"') < deploy.indexOf('post-verify.sh'));
    assert.ok(rollback.indexOf('verify_public "$origin" "$commit" "$expected_manifest"') < rollback.indexOf('post-verify.sh'));
});

test('lock cleanup intent and traps precede remote lock acquisition without silent release failures', async () => {
    for (const name of ['deploy.sh', 'rollback.sh']) {
        const script = await readFile(`shell/${name}`, 'utf8');
        const intent = script.indexOf('lock_cleanup_intent=1');
        const traps = script.indexOf('install_lock_cleanup_traps', intent);
        const acquisition = script.indexOf('acquire-lock.sh', traps);
        assert.ok(intent >= 0 && traps > intent && acquisition > traps, name);
    }
    const operation = await readFile('shell/operation.sh', 'utf8');
    assert.doesNotMatch(operation, /release_owned_lock[^\n]*\|\| true/);
    assert.match(operation, /remote lock may be stale/);
});

test('switch intent is durable before either current symlink operation', async () => {
    for (const name of ['deploy.sh', 'rollback.sh']) {
        const script = await readFile(`shell/${name}`, 'utf8');
        const intent = script.indexOf('touch "$lock/switch-intent"');
        const link = script.indexOf('ln -sfn "$release_link" "$root/current.next"', intent);
        const move = script.indexOf('mv -Tf "$root/current.next" "$root/current"', intent);
        assert.ok(intent >= 0 && link > intent && move > link, name);
    }
    const restoration = await readFile('shell/restore-release.sh', 'utf8');
    assert.match(restoration, /\[ -f "\$lock\/switch-intent" \] \|\| exit 3/);
});

test('hooks cannot replace common preparation or exact public checks', async () => {
    const postDeploy = await readFile('shell/post-deploy.sh', 'utf8');
    assert.ok(postDeploy.indexOf('test -f dist/src/start.js') < postDeploy.indexOf('prepare-release.sh'));
    assert.ok(postDeploy.indexOf('corepack pnpm install --frozen-lockfile --prod --ignore-scripts') < postDeploy.indexOf('prepare-release.sh'));
    assert.ok(postDeploy.indexOf('prepare-release.sh') < postDeploy.indexOf('touch .ready'));
    for (const name of ['deploy.sh', 'rollback.sh']) {
        const script = await readFile(`shell/${name}`, 'utf8');
        assert.ok(script.indexOf('verify_public') < script.indexOf('post-verify.sh'));
    }
});

test('optional hooks must be tracked regular files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-hooks-'));
    const hookDirectory = join(directory, 'connector-deployment');
    const hook = join(hookDirectory, 'post-verify.sh');
    await mkdir(hookDirectory);
    execFileSync('git', ['init', '-q'], { cwd: directory });
    await writeFile(hook, '#!/bin/sh\nexit 0\n');
    const command = `. "${resolve('shell/hooks.sh')}"; validate_optional_hooks`;
    assert.notEqual(spawnSync('sh', ['-c', command], { cwd: directory }).status, 0);
    execFileSync('git', ['add', 'connector-deployment/post-verify.sh'], { cwd: directory });
    assert.equal(spawnSync('sh', ['-c', command], { cwd: directory }).status, 0);
    await rm(hook);
    await symlink('missing-hook', hook);
    assert.notEqual(spawnSync('sh', ['-c', command], { cwd: directory }).status, 0);
});
