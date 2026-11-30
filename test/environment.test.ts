import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { readEnvironment } from '../src/environment.js';

const dev = {
    environment: 'dev',
    apiOrigin: 'https://api-dev.helloerik.ai',
    connectorOrigin: 'https://drive-dev.helloerik.ai',
    targetIdentifier: 'drive-dev',
    podName: 'pod-drive-dev-node',
    deployHost: 'deploy@runner.example.net',
    remoteRoot: '/var/lib/pods/drive-dev/src',
    requiredSettings: ['HOST', 'ERIK_API_URL'],
};
const local = {
    ...dev,
    environment: 'local',
    apiOrigin: 'http://127.0.0.1:3001',
    connectorOrigin: 'http://localhost:3002',
    targetIdentifier: 'local',
    podName: 'local',
    deployHost: 'local',
    remoteRoot: 'local',
    requiredSettings: ['ERIK_API_URL'],
};
const production = {
    ...dev,
    environment: 'production',
    apiOrigin: 'https://api.helloerik.ai',
    connectorOrigin: 'https://drive.helloerik.ai',
    targetIdentifier: 'drive',
};

async function descriptor(value: unknown): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'connector-environment-'));
    const path = join(directory, 'environment.json');
    await writeFile(path, JSON.stringify(value));
    return path;
}

test('accepts the exact dev environment pairing', async () => {
    assert.equal((await readEnvironment(await descriptor(dev), true)).environment, 'dev');
});

test('refuses mismatched API, target naming, and missing HOST', async () => {
    await assert.rejects(readEnvironment(await descriptor({ ...dev, apiOrigin: 'https://api.helloerik.ai' })), /exactly match/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, targetIdentifier: 'drive' })), /-dev suffix/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: ['ERIK_API_URL'] })), /require HOST/);
});

test('keeps production names unqualified and deployment dev-only at the command layer', async () => {
    assert.equal((await readEnvironment(await descriptor(production))).environment, 'production');
    await assert.rejects(readEnvironment(await descriptor({ ...production, connectorOrigin: 'https://drive-demo.helloerik.ai' })), /unqualified/);
    await assert.rejects(readEnvironment(await descriptor({ ...production, targetIdentifier: 'drive-dev' })), /unqualified/);
});

test('enforces descriptor shape and exact origin syntax', async () => {
    await assert.rejects(readEnvironment(await descriptor([])), /must be an object/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, extra: true })), /unknown fields/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, environment: 'staging' })), /Unknown environment/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, connectorOrigin: 'https://drive-dev.helloerik.ai/path' })), /must be an origin/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, connectorOrigin: 'http://drive-dev.helloerik.ai' })), /must be an origin/);
    await assert.rejects(readEnvironment(await descriptor({ ...local, connectorOrigin: 'http://example.test:3002' })), /must be an origin/);
});

test('enforces deployed placeholders, local refusal, and exact dev topology', async () => {
    assert.equal((await readEnvironment(await descriptor(local))).environment, 'local');
    await assert.rejects(readEnvironment(await descriptor(local), true), /local descriptor cannot be deployed/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, deployHost: 'runner.example.net' }), true), /Invalid dev deploy host/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, deployHost: 'deploy@CHANGE_ME' }), true), /placeholder/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, podName: 'pod-other-dev-node' })), /Pod name/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, remoteRoot: '/var/lib/pods/other-dev/src' })), /Remote root/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, connectorOrigin: 'https://drive.helloerik.ai' })), /-dev\.helloerik\.ai suffix/);
});

test('enforces required setting names, uniqueness, HOST, and retired names', async () => {
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: [] })), /setting names/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: ['HOST', 'bad-name'] })), /setting names/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: ['HOST', 'HOST'] })), /duplicates/);
    await assert.rejects(readEnvironment(await descriptor({ ...dev, requiredSettings: ['HOST', 'ERIK_APP_URL'] })), /retired/);
});

test('accepts a connector-owned structural deployment block reason', async () => {
    const reason = 'Dev pod provisioning is not complete';
    const blocked = await readEnvironment(await descriptor({ ...dev, deploymentBlockedReason: reason }));
    assert.equal(blocked.deploymentBlockedReason, reason);
});

test('refuses empty, untrimmed, or non-string deployment block reasons', async () => {
    for (const deploymentBlockedReason of ['', '   ', ' leading', 'trailing ', 42]) {
        await assert.rejects(
            readEnvironment(await descriptor({ ...dev, deploymentBlockedReason })),
            /deploymentBlockedReason must be a non-empty trimmed string/,
        );
    }
});

test('deployed validation refuses with the exact connector-owned reason before other deployment checks', async () => {
    const reason = 'Provision the Dev target before deployment';
    const path = await descriptor({ ...dev, deployHost: 'deploy@CHANGE_ME', deploymentBlockedReason: reason });
    await assert.rejects(readEnvironment(path, true), error => error instanceof Error && error.message === reason);
    const result = spawnSync(process.execPath, [resolve('dist/src/cli.js'), 'validate-environment', path, '--deployed'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(reason));
    assert.doesNotMatch(result.stderr, /placeholder/);
});
