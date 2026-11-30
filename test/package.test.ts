import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('CLI dispatches environment validation from a consumer directory', async () => {
    const consumer = await mkdtemp(join(tmpdir(), 'connector-consumer-'));
    const path = join(consumer, 'local.json');
    await writeFile(path, JSON.stringify({
        environment: 'local', apiOrigin: 'http://127.0.0.1:3001', connectorOrigin: 'http://127.0.0.1:3002',
        targetIdentifier: 'local', podName: 'local', deployHost: 'local', remoteRoot: 'local', requiredSettings: ['ERIK_API_URL'],
    }));
    const output = execFileSync(resolve('node_modules/.bin/tsx'), [resolve('src/cli.ts'), 'validate-environment', path], { cwd: consumer, encoding: 'utf8' });
    assert.match(output, /valid: local/);
});

test('package metadata ships the CLI, dist, and all package-owned shell machinery', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { private: boolean; bin: unknown; files: string[]; exports: Record<string, string> };
    assert.equal(pkg.private, true);
    assert.deepEqual(pkg.files, ['dist', 'shell', 'README.md']);
    assert.ok(pkg.bin);
    assert.equal(pkg.exports['.'], './dist/src/index.js');
    for (const file of ['acquire-lock.sh', 'create-artifact.sh', 'deploy.sh', 'rollback.sh', 'public-verification.sh', 'post-deploy.sh', 'secret-scan.sh', 'hooks.sh', 'operation.sh', 'release-lock.sh', 'restore-release.sh']) {
        assert.match(await readFile(join('shell', file), 'utf8'), /#!/);
    }
});

test('packed package runs its compiled bin, exports, and package-owned shell from a consumer', async () => {
    const staging = await mkdtemp(join(tmpdir(), 'connector-package-'));
    const consumer = join(staging, 'consumer');
    const packs = join(staging, 'packs');
    await mkdir(consumer);
    await mkdir(packs);
    const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', packs], { encoding: 'utf8' })) as Array<{ filename: string }>;
    const archive = join(packs, packed[0]!.filename);
    await writeFile(join(consumer, 'package.json'), JSON.stringify({
        name: 'consumer',
        private: true,
        type: 'module',
        scripts: { 'rollback:dev': 'connector-deployment rollback environments/dev.json' },
    }));
    await writeFile(join(consumer, '.gitignore'), 'node_modules/\n');
    execFileSync('npm', ['install', '--ignore-scripts', '--no-package-lock', archive], { cwd: consumer, stdio: 'pipe' });
    const runtime = join(consumer, 'node_modules/@helloerik-ai/connector-runtime');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'package.json'), JSON.stringify({
        name: '@helloerik-ai/connector-runtime',
        version: '0.1.0',
        type: 'module',
        exports: { '.': { import: './index.js' } },
    }));
    await writeFile(join(runtime, 'index.js'), `export function parseConnectorManifest(value) {
    if (!value || value.valid !== true) throw new Error('rejected manifest ' + String(value?.secret));
}
`);
    execFileSync('git', ['init', '-q'], { cwd: consumer });
    execFileSync('git', ['add', 'package.json', '.gitignore'], { cwd: consumer });
    const descriptorPath = join(consumer, 'local.json');
    await writeFile(descriptorPath, JSON.stringify({
        environment: 'local', apiOrigin: 'http://127.0.0.1:3001', connectorOrigin: 'http://127.0.0.1:3002',
        targetIdentifier: 'local', podName: 'local', deployHost: 'local', remoteRoot: 'local', requiredSettings: ['ERIK_API_URL'],
    }));
    const bin = join(consumer, 'node_modules/.bin/connector-deployment');
    assert.match(execFileSync(bin, ['validate-environment', descriptorPath], { cwd: consumer, encoding: 'utf8' }), /valid: local/);
    const rollback = spawnSync('pnpm', ['rollback:dev', '--', 'a'.repeat(40)], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(rollback.status, 0);
    assert.match(`${rollback.stdout}${rollback.stderr}`, /dirty worktree/);
    assert.doesNotMatch(`${rollback.stdout}${rollback.stderr}`, /Rollback requires a full/);
    await mkdir(join(consumer, 'dist'));
    const manifest = join(consumer, 'dist/connector-manifest.json');
    await writeFile(manifest, JSON.stringify({ valid: true }));
    assert.match(execFileSync(bin, ['validate-manifest'], { cwd: consumer, encoding: 'utf8' }), /Manifest is valid/);
    const sentinel = 'MANIFEST_SECRET_MUST_NOT_APPEAR';
    await writeFile(manifest, `{"secret":"${sentinel}"`);
    const malformed = spawnSync(bin, ['validate-manifest'], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(malformed.status, 0);
    assert.doesNotMatch(`${malformed.stdout}${malformed.stderr}`, new RegExp(sentinel));
    await writeFile(manifest, JSON.stringify({ valid: false, secret: sentinel }));
    const rejected = spawnSync(bin, ['validate-manifest'], { cwd: consumer, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.doesNotMatch(`${rejected.stdout}${rejected.stderr}`, new RegExp(sentinel));
    execFileSync(bin, ['secret-scan'], { cwd: consumer, stdio: 'pipe' });
    const exported = execFileSync(process.execPath, ['--input-type=module', '--eval', "import { selectBuildCommit } from '@helloerik-ai/connector-deployment'; process.stdout.write(selectBuildCommit('a'.repeat(40), false, 'dev'))"], { cwd: consumer, encoding: 'utf8' });
    assert.equal(exported, 'a'.repeat(40));
});
