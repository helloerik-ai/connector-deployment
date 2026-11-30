import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const verification = resolve('shell/public-verification.sh');
const commit = 'b'.repeat(40);

async function verify(manifest: string, servedManifest = manifest, servedCommit = commit): Promise<boolean> {
    const bin = await mkdtemp(join(tmpdir(), 'connector-curl-'));
    const curl = join(bin, 'curl');
    await writeFile(curl, `#!/bin/sh\ncase "$*" in */health) printf '%s' '${JSON.stringify({ status: 'ready', buildCommit: servedCommit })}';; *) printf '%s' '${servedManifest}';; esac\n`);
    await chmod(curl, 0o755);
    try {
        execFileSync('sh', ['-c', `. "${verification}"; verify_public https://connector.example "${commit}" '${manifest}'`], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
        return true;
    } catch {
        return false;
    }
}

test('requires the exact health commit and byte-equal manifest', async () => {
    assert.equal(await verify('{"id":"drive"}'), true);
    assert.equal(await verify('{"id":"drive"}', '{ "id": "drive" }'), false);
    assert.equal(await verify('{"id":"drive"}', '{"id":"drive"}', 'c'.repeat(40)), false);
});
