// What the test runner (internal/test_run), bun:test, vitest and their helpers share: the tree a file registers, the
// test that runs, and the clean-up at the end of a file.
'use strict';

function makeSuite(name, parent, mode) {
    return { kind: 'describe', name, parent, mode, options: {}, fn: undefined, task: null, children: [], beforeAll: [], afterAll: [], beforeEach: [], afterEach: [], aroundEach: [], aroundAll: [],
        overrides: null };
}

/// One attempt of a test: its assertions, and what has to run or to settle before it ends. `task` is null outside a test.
function makeRecord(task) {
    return { task, vitest: false, expectCalls: 0, assertionsExpected: null, hasAssertions: false, soft: [], pending: new Set(), finished: [], failed: [],
        errors: [], outcome: null, testName: null, snapshots: new Map(), lateHooks: [], concurrent: false, abort: null };
}

const kConfig = { clearMocks: undefined, mockReset: false, restoreMocks: false, unstubEnvs: false, unstubGlobals: false, testTimeout: 5000, hookTimeout: undefined, maxConcurrency: 20 };

const state = {
    root: null,
    current: null,      // the block that is open; null while tests run
    test: null,         // the record of the test that runs, when it runs alone
    context: null,      // an AsyncLocalStorage of the records, once tests run at the same time
    outside: makeRecord(null),
    currentFile: undefined,
    snapshots: null,    // the runner's store of the file
    update: false,      // -u
    ci: false,          // no new snapshots
    onlyUsed: false,
    shuffled: false,
    preloading: false,  // a preload script runs: what it makes stays from file to file
    config: { ...kConfig },
    /// The record that an assertion counts for.
    running() { return (state.context !== null && state.context.getStore()) || state.test || state.outside; },
    // (node:test sets this one: 'skip' or 'todo'.)
    get outcome() { return state.running().outcome; },
    set outcome(v) { state.running().outcome = v; },
};

const cleanups = [];
/// `fn` runs when a test file ends.
state.atFileEnd = (fn) => { cleanups.push(fn); };
state.endFile = () => { for (const fn of cleanups) fn(); };
const preloaded = [];
/// `fn` runs when the preload scripts have run.
state.afterPreload = (fn) => { preloaded.push(fn); };
state.endPreload = () => { for (const fn of preloaded) fn(); };
state.resetFile = () => {
    state.root = makeSuite('', null, {});
    state.current = state.root;
    state.onlyUsed = false;
    state.shuffled = false;
    state.outside = makeRecord(null);
};
state.makeSuite = makeSuite;
state.makeRecord = makeRecord;
state.resetFile();

module.exports = state;
