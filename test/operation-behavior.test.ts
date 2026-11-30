import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('HUP, INT, and TERM exit nonzero, run EXIT cleanup, and never continue', async () => {
    const operation = resolve('shell/operation.sh');
    for (const [signal, status] of [['HUP', 129], ['INT', 130], ['TERM', 143]] as const) {
        const directory = await mkdtemp(join(tmpdir(), 'connector-signal-'));
        const log = join(directory, 'events');
        const command = `. "${operation}"; release_owned_lock() { printf 'cleanup\n' >> "$LOG"; }; lock_cleanup_intent=1; install_lock_cleanup_traps; kill -${signal} $$; printf 'continued\n' >> "$LOG"`;
        const result = spawnSync('sh', ['-c', command], { env: { ...process.env, LOG: log } });
        assert.equal(result.status, status, signal);
        assert.equal(await readFile(log, 'utf8'), 'cleanup\n');
    }
});

test('same-process operations generate distinct cryptographically random lock owners', () => {
    const operation = resolve('shell/operation.sh');
    const command = `. "${operation}"; new_lock_owner deploy-${'a'.repeat(40)}; new_lock_owner deploy-${'a'.repeat(40)}`;
    const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const owners = result.stdout.trim().split('\n');
    assert.equal(owners.length, 2);
    assert.notEqual(owners[0], owners[1]);
    for (const owner of owners) assert.match(owner!, new RegExp(`^deploy-${'a'.repeat(40)}-[0-9a-f]{32}$`));
});

test('lock owner generation explicitly refuses crypto command failure', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-lock-nonce-'));
    await writeFile(join(directory, 'node'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
    const command = `. "${resolve('shell/operation.sh')}"; new_lock_owner deploy-${'a'.repeat(40)}`;
    const result = spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${directory}:${process.env.PATH}` } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Failed to generate a deployment lock nonce/);
});

test('a failed lock release turns success into failure and warns about a stale lock', () => {
    const operation = resolve('shell/operation.sh');
    const command = `. "${operation}"; release_owned_lock() { return 1; }; lock_cleanup_intent=1; install_lock_cleanup_traps; exit 0`;
    const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WARNING:.*remote lock may be stale/);
});

test('an interrupt during uncertain lock acquisition exits and releases the owned lock', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-acquire-signal-'));
    const bin = join(directory, 'bin');
    const count = join(directory, 'count');
    const remoteLock = join(directory, 'remote-lock');
    const continued = join(directory, 'continued');
    await mkdir(bin);
    await writeFile(join(bin, 'ssh'), `#!/bin/sh
count=0
[ ! -f "$COUNT" ] || count=$(cat "$COUNT")
count=$((count + 1))
printf '%s\n' "$count" > "$COUNT"
if [ "$count" -eq 1 ]; then
    touch "$REMOTE_LOCK"
    kill -TERM "$PPID"
    sleep 0.1
    exit 0
fi
rm -f "$REMOTE_LOCK"
`, { mode: 0o755 });
    const operation = resolve('shell/operation.sh');
    const command = `. "${operation}"; host=fake; root=/remote; lock_owner=ours; CONNECTOR_DEPLOYMENT_SHELL="${resolve('shell')}"; lock_cleanup_intent=1; install_lock_cleanup_traps; ssh fake acquire; touch "$CONTINUED"`;
    const result = spawnSync('sh', ['-c', command], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COUNT: count, REMOTE_LOCK: remoteLock, CONTINUED: continued },
    });
    assert.equal(result.status, 143);
    await assert.rejects(access(remoteLock));
    await assert.rejects(access(continued));
    assert.equal(await readFile(count, 'utf8'), '2\n');
});

test('lock release removes only the matching owner and treats absent or foreign locks as success', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-release-lock-'));
    const lock = join(directory, '.deploy-lock');
    const script = resolve('shell/release-lock.sh');
    assert.equal(spawnSync('sh', [script, directory, 'ours']).status, 0);
    await mkdir(lock);
    await writeFile(join(lock, 'owner'), 'theirs\n');
    assert.equal(spawnSync('sh', [script, directory, 'ours']).status, 0);
    await access(lock);
    assert.equal(spawnSync('sh', [script, directory, 'theirs']).status, 0);
    await assert.rejects(access(lock));
});

test('failed foreign acquisition cleanup cannot remove an active lock', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-acquire-lock-'));
    const targetRoot = join(directory, 'drive-dev');
    const root = join(targetRoot, 'src');
    const bin = join(directory, 'bin');
    await mkdir(root, { recursive: true });
    await mkdir(bin);
    await writeFile(join(bin, 'ln'), '#!/bin/sh\n[ "$1" = -sT ] || exit 2\nsource=$2; destination=$3\n[ ! -e "$destination" ] && [ ! -L "$destination" ] || exit 1\nexec /bin/ln -s "$source" "$destination"\n', { mode: 0o755 });
    await writeFile(join(targetRoot, 'target-id'), 'drive-dev\n');
    const acquire = resolve('shell/acquire-lock.sh');
    const release = resolve('shell/release-lock.sh');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    assert.equal(spawnSync('sh', [acquire, root, 'other-dev', 'owner-one'], { env }).status, 1);
    assert.equal(spawnSync('sh', [acquire, root, 'drive-dev', 'owner-one'], { env }).status, 0);
    assert.equal(await readlink(join(root, '.deploy-lock')), '.deploy-lock-claims/owner-one');
    const occupied = spawnSync('sh', [acquire, root, 'drive-dev', 'owner-two'], { encoding: 'utf8', env });
    assert.notEqual(occupied.status, 0);
    assert.match(occupied.stderr, /Another deployment owns/);
    assert.equal(spawnSync('sh', [release, root, 'owner-two']).status, 0);
    assert.equal(await readlink(join(root, '.deploy-lock')), '.deploy-lock-claims/owner-one');
    assert.equal(spawnSync('sh', [release, root, 'owner-one']).status, 0);
    await assert.rejects(access(join(root, '.deploy-lock')));
});

test('cleanup removes its own prepared but not activated lock claim', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-lock-claim-'));
    const claim = join(directory, '.deploy-lock-claims/owner');
    await mkdir(claim, { recursive: true });
    assert.equal(spawnSync('sh', [resolve('shell/release-lock.sh'), directory, 'owner']).status, 0);
    await assert.rejects(access(claim));
});

test('cleanup removes its own activated lock even if interruption preceded owner-file write', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-incomplete-lock-'));
    const claim = join(directory, '.deploy-lock-claims/owner');
    await mkdir(claim, { recursive: true });
    execFileSync('ln', ['-s', '.deploy-lock-claims/owner', join(directory, '.deploy-lock')]);
    assert.equal(spawnSync('sh', [resolve('shell/release-lock.sh'), directory, 'owner']).status, 0);
    await assert.rejects(access(join(directory, '.deploy-lock')));
    await assert.rejects(access(claim));
});

test('rollback accepts direct and separator SHA forms, rejects extras, and checks dirty state before hooks', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'connector-dirty-rollback-'));
    await mkdir(join(consumer, 'connector-deployment'));
    const hook = join(consumer, 'connector-deployment/pre-rollback.sh');
    await writeFile(hook, '#!/bin/sh\ntouch hook-ran\n');
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: consumer });
    execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: consumer });
    execFileSync('git', ['add', 'connector-deployment/pre-rollback.sh'], { cwd: consumer });
    execFileSync('git', ['commit', '-qm', 'hook'], { cwd: consumer });
    await writeFile(hook, '#!/bin/sh\ntouch hook-ran\n# modified after review\n');
    const cli = resolve('dist/src/cli.js');
    const direct = spawnSync(process.execPath, [cli, 'rollback', 'missing.json', 'a'.repeat(40)], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(direct.status, 0);
    assert.match(direct.stderr, /dirty worktree/);
    assert.doesNotMatch(direct.stderr, /Rollback requires a full/);
    const separated = spawnSync(process.execPath, [cli, 'rollback', 'missing.json', '--', 'a'.repeat(40)], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(separated.status, 0);
    assert.match(separated.stderr, /dirty worktree/);
    assert.doesNotMatch(separated.stderr, /Rollback requires a full/);
    const extra = spawnSync(process.execPath, [cli, 'rollback', 'missing.json', 'a'.repeat(40), 'unexpected'], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(extra.status, 0);
    assert.match(extra.stderr, /Usage: connector-deployment rollback/);
    await assert.rejects(access(join(consumer, 'hook-ran')));
});

test('secret scan reports only the filename, never the matching line', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'connector-secret-scan-'));
    const secret = `AKIA${'A'.repeat(16)}`;
    await writeFile(join(consumer, 'credentials.txt'), `prefix ${secret} suffix\n`);
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    const result = spawnSync('sh', [resolve('shell/secret-scan.sh')], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /credentials\.txt/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(secret));
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /prefix|suffix/);
});

async function restorationFixture(previous: boolean): Promise<{
    root: string;
    bin: string;
    failed: string;
    prior: string;
}> {
    const directory = await mkdtemp(join(tmpdir(), 'connector-restoration-'));
    const targetRoot = join(directory, 'target');
    const root = join(targetRoot, 'src');
    const bin = join(directory, 'bin');
    const failed = 'b'.repeat(40);
    const prior = 'a'.repeat(40);
    await mkdir(join(root, '.deploy-lock'), { recursive: true });
    await mkdir(join(root, 'releases', failed), { recursive: true });
    await mkdir(bin);
    await writeFile(join(targetRoot, 'target-id'), 'drive-dev\n');
    await writeFile(join(root, '.deploy-lock/owner'), 'owner\n');
    await writeFile(join(root, '.deploy-lock/created'), '1\n');
    await writeFile(join(root, '.deploy-lock/switch-intent'), '');
    await writeFile(join(root, '.deploy-lock/previous'), previous ? `releases/${prior}\n` : '\n');
    await execFileSync('ln', ['-s', `releases/${failed}`, join(root, 'current')]);
    if (previous) {
        await mkdir(join(root, 'releases', prior, 'dist'), { recursive: true });
        const artifact = 'retained artifact';
        const digest = createHash('sha256').update(artifact).digest('hex');
        await writeFile(join(root, 'releases', prior, '.artifact.tgz'), artifact);
        await writeFile(join(root, 'releases', prior, '.artifact.sha256'), `${digest}\n`);
        await writeFile(join(root, 'releases', prior, '.ready'), '');
        await writeFile(join(root, 'releases', prior, 'dist/build-commit'), `${prior}\n`);
        await writeFile(join(root, 'releases', prior, 'dist/connector-manifest.json'), '{}');
    }
    await writeFile(join(bin, 'sudo'), '#!/bin/sh\n[ "$1" = podman ] && [ "$2" = restart ] || exit 2\n[ "${FAIL_RESTART:-0}" -eq 0 ]\n', { mode: 0o755 });
    await writeFile(join(bin, 'mv'), '#!/bin/sh\nif [ "$1" = -Tf ]; then shift; source=$1; destination=$2; rm -f "$destination"; exec /bin/mv "$source" "$destination"; fi\nexec /bin/mv "$@"\n', { mode: 0o755 });
    return { root, bin, failed, prior };
}

test('restoration selects the exact previous relative release before deleting a failed deploy', async () => {
    const fixture = await restorationFixture(true);
    const result = spawnSync('sh', [resolve('shell/restore-release.sh'), fixture.root, 'pod', 'drive-dev', 'owner', fixture.failed, '1'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), fixture.prior);
    assert.equal(await readlink(join(fixture.root, 'current')), `releases/${fixture.prior}`);
    await assert.rejects(access(join(fixture.root, 'releases', fixture.failed)));
});

test('restoration with no previous release removes current, including rollback restart failure', async () => {
    const fixture = await restorationFixture(false);
    const result = spawnSync('sh', [resolve('shell/restore-release.sh'), fixture.root, 'pod', 'drive-dev', 'owner', fixture.failed, '0'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}`, FAIL_RESTART: '1' },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Restoration restart failed/);
    await assert.rejects(access(join(fixture.root, 'current')));
});

test('failed restoration restart does not delete the failed deploy or claim success', async () => {
    const fixture = await restorationFixture(true);
    const result = spawnSync('sh', [resolve('shell/restore-release.sh'), fixture.root, 'pod', 'drive-dev', 'owner', fixture.failed, '1'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}`, FAIL_RESTART: '1' },
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    await access(join(fixture.root, 'releases', fixture.failed));
});

test('restoration refuses an invalid failed commit before deletion and reports no-switch distinctly', async () => {
    const invalid = await restorationFixture(false);
    const invalidResult = spawnSync('sh', [resolve('shell/restore-release.sh'), invalid.root, 'pod', 'drive-dev', 'owner', '../release', '1'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${invalid.bin}:${process.env.PATH}` },
    });
    assert.notEqual(invalidResult.status, 0);
    assert.match(invalidResult.stderr, /full lowercase Git SHA/);
    await access(join(invalid.root, 'releases', invalid.failed));

    const noSwitch = await restorationFixture(false);
    await rm(join(noSwitch.root, '.deploy-lock/switch-intent'));
    const noSwitchResult = spawnSync('sh', [resolve('shell/restore-release.sh'), noSwitch.root, 'pod', 'drive-dev', 'owner', noSwitch.failed, '0'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${noSwitch.bin}:${process.env.PATH}` },
    });
    assert.equal(noSwitchResult.status, 3);
    assert.equal(await readlink(join(noSwitch.root, 'current')), `releases/${noSwitch.failed}`);
    const wrongOwner = spawnSync('sh', [resolve('shell/restore-release.sh'), noSwitch.root, 'pod', 'drive-dev', 'other-owner', noSwitch.failed, '0'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${noSwitch.bin}:${process.env.PATH}` },
    });
    assert.equal(wrongOwner.status, 1);
    assert.match(wrongOwner.stderr, /lock ownership was lost/);
});

test('operation helper reports a verified no-switch refusal without claiming failed restoration', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'connector-no-switch-'));
    const bin = join(directory, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'ssh'), '#!/bin/sh\ncat >/dev/null\nexit 3\n', { mode: 0o755 });
    const command = `. "${resolve('shell/operation.sh')}"; host=fake; root=/remote; pod=pod; target=drive-dev; lock_owner=owner; CONNECTOR_DEPLOYMENT_SHELL="${resolve('shell')}"; restore_previous_release deployment 1 "${'a'.repeat(40)}" 1`;
    const result = spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(result.status, 0);
    assert.match(result.stderr, /failed before switching current; no restoration was needed/);
    assert.doesNotMatch(result.stderr, /restoration failed/);
});

test('restoration refuses previous provenance or digest mismatch before switching', async () => {
    const fixture = await restorationFixture(true);
    await writeFile(join(fixture.root, 'releases', fixture.prior, '.artifact.sha256'), `${'0'.repeat(64)}\n`);
    const result = spawnSync('sh', [resolve('shell/restore-release.sh'), fixture.root, 'pod', 'drive-dev', 'owner', fixture.failed, '1'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}` },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /artifact digest check/);
    assert.equal(await readlink(join(fixture.root, 'current')), `releases/${fixture.failed}`);
});

test('switch intent makes restoration idempotent when current never changed', async () => {
    const fixture = await restorationFixture(true);
    await rm(join(fixture.root, 'current'));
    await symlink(`releases/${fixture.prior}`, join(fixture.root, 'current'));
    const args = [resolve('shell/restore-release.sh'), fixture.root, 'pod', 'drive-dev', 'owner', fixture.failed, '0'];
    const options = { encoding: 'utf8' as const, env: { ...process.env, PATH: `${fixture.bin}:${process.env.PATH}` } };
    const first = spawnSync('sh', args, options);
    const second = spawnSync('sh', args, options);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(first.stdout.trim(), fixture.prior);
    assert.equal(second.stdout.trim(), fixture.prior);
    assert.equal(await readlink(join(fixture.root, 'current')), `releases/${fixture.prior}`);
});
