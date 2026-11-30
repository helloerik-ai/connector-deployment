const fullCommit = /^[0-9a-f]{40}$/;

export function selectBuildCommit(commit: string | undefined, dirty: boolean, environment: string | undefined): string {
    const nonlocal = environment !== undefined && environment !== 'local';
    if (!commit) {
        if (nonlocal) throw new Error('Cannot build a nonlocal connector without Git metadata');
        return 'development';
    }
    if (!fullCommit.test(commit)) throw new Error('Git returned an invalid build commit');
    if (dirty) {
        if (nonlocal) throw new Error('Cannot build a nonlocal connector from a dirty Git checkout');
        return 'development';
    }
    return commit;
}
