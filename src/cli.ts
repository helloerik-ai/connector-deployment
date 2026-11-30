#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readEnvironment } from './environment.js';
import { selectBuildCommit } from './provenance.js';

const root = process.cwd();
const modulePath = fileURLToPath(import.meta.url);
const shellRoot = join(dirname(modulePath), modulePath.includes(`${join('dist', 'src')}`) ? '../../shell' : '../shell');

function usage(): never {
    throw new Error('Usage: connector-deployment <clean|validate-manifest|validate-environment|validate-environments|write-build-provenance|write-build-manifest|artifact|deploy|rollback|secret-scan> [arguments]');
}

function git(args: string[]): string | undefined {
    try {
        return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return undefined;
    }
}

async function validateManifest(): Promise<void> {
    const raw = await readFile(join(root, 'dist/connector-manifest.json'), 'utf8');
    const result = spawnSync(process.execPath, [
        '--input-type=module',
        '--eval',
        `import { readFileSync } from 'node:fs';
try {
    const runtime = await import('@helloerik-ai/connector-runtime');
    if (typeof runtime.parseConnectorManifest !== 'function') throw new Error();
    await runtime.parseConnectorManifest(JSON.parse(readFileSync(0, 'utf8')));
} catch {
    process.exitCode = 1;
}`,
    ], {
        cwd: root,
        input: raw,
        encoding: 'utf8',
        stdio: ['pipe', 'ignore', 'ignore'],
    });
    if (result.error) throw new Error('Manifest validation could not start', { cause: result.error });
    if (result.status !== 0) throw new Error('Manifest validation failed');
    console.log('Manifest is valid');
}

async function writeBuildProvenance(): Promise<void> {
    const commit = git(['rev-parse', 'HEAD']);
    const status = commit === undefined ? undefined : git(['status', '--porcelain', '--untracked-files=normal']);
    const buildCommit = selectBuildCommit(commit, status === undefined || status.length > 0, process.env.ERIK_ENVIRONMENT);
    const output = join(root, 'dist/build-commit');
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${buildCommit}\n`, { mode: 0o444 });
    await chmod(output, 0o444);
    console.log(`Build provenance: ${buildCommit}`);
}

async function writeBuildManifest(): Promise<void> {
    const source = pathToFileURL(join(root, 'dist/src/manifest.js'));
    source.searchParams.set('deployment', String(Date.now()));
    const module = await import(source.href) as { manifest?: unknown };
    if (module.manifest === undefined) throw new Error('dist/src/manifest.js does not export manifest');
    const output = join(root, 'dist/connector-manifest.json');
    await writeFile(output, JSON.stringify(module.manifest), { mode: 0o444 });
    await chmod(output, 0o444);
}

function runShell(name: string, args: string[]): void {
    const result = spawnSync('sh', [join(shellRoot, name), ...args], {
        cwd: root,
        stdio: 'inherit',
        env: {
            ...process.env,
            CONNECTOR_DEPLOYMENT_CLI: fileURLToPath(import.meta.url),
            CONNECTOR_DEPLOYMENT_SHELL: shellRoot,
        },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
    case 'clean':
        await Promise.all([
            rm(join(root, 'dist'), { recursive: true, force: true }),
            rm(join(root, 'artifacts'), { recursive: true, force: true }),
        ]);
        break;
    case 'validate-manifest':
        await validateManifest();
        break;
    case 'validate-environment': {
        const path = args[0];
        if (!path) usage();
        const descriptor = await readEnvironment(path, args.includes('--deployed'));
        console.log(`Environment descriptor is valid: ${descriptor.environment}`);
        break;
    }
    case 'validate-environments':
        for (const environment of ['local', 'dev', 'production'] as const) {
            const descriptor = await readEnvironment(join('environments', `${environment}.json`));
            if (descriptor.environment !== environment) throw new Error(`${environment}.json has the wrong environment identity`);
        }
        console.log('Environment descriptors are structurally valid');
        break;
    case 'write-build-provenance':
        await writeBuildProvenance();
        break;
    case 'write-build-manifest':
        await writeBuildManifest();
        break;
    case 'artifact':
        runShell('create-artifact.sh', args);
        break;
    case 'deploy':
        runShell('deploy.sh', args);
        break;
    case 'rollback':
        runShell('rollback.sh', args);
        break;
    case 'secret-scan':
        runShell('secret-scan.sh', args);
        break;
    default:
        usage();
}
