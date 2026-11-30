import assert from 'node:assert/strict';
import test from 'node:test';
import { selectBuildCommit } from '../src/provenance.js';

const commit = 'a'.repeat(40);

test('selects only clean full Git metadata for deployable builds', () => {
    assert.equal(selectBuildCommit(commit, false, 'dev'), commit);
    assert.throws(() => selectBuildCommit(undefined, false, 'dev'), /without Git metadata/);
    assert.throws(() => selectBuildCommit(commit, true, 'production'), /dirty Git checkout/);
    assert.throws(() => selectBuildCommit('abc', false, 'dev'), /invalid build commit/);
});

test('development identity is local-only', () => {
    assert.equal(selectBuildCommit(undefined, true, undefined), 'development');
    assert.equal(selectBuildCommit(commit, true, 'local'), 'development');
});
