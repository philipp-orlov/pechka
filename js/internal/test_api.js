// test, describe and the hooks of bun:test and of vitest: they build the tree that the runner walks. `vitest` picks the
// behavior where the two differ, as Bun's documentation lists it.
'use strict';

const state = require('internal/test_state');
const { oneLine } = require('internal/test_print');
const fixtures = require('internal/test_fixtures');

const kFlags = Symbol('flags');

/// The rows of a table: an array, or a tagged template whose first line names the columns.
function rowsOf(table, values) {
    if (table !== null && typeof table === 'object' && Array.isArray(table.raw)) {
        const names = table[0].split('\n').map((l) => l.trim()).filter(Boolean)[0].split('|').map((n) => n.trim()).filter(Boolean);
        const rows = [];
        for (let i = 0; i < values.length; i += names.length) rows.push(Object.fromEntries(names.map((n, j) => [n, values[i + j]])));
        return rows;
    }
    if (table === null || typeof table !== 'object' || typeof table[Symbol.iterator] !== 'function') throw new Error(`Expected array, got ${typeof table === 'object' ? 'null' : String(table)}`);
    return [...table];
}
function titleOf(title, args, index, vitest) {
    const text = (v) => oneLine(v, vitest ? 40 : Infinity);
    let i = 0;
    const isRow = args.length > 0 && args[0] !== null && typeof args[0] === 'object';
    return title.replace(/%[sdifjoOp#$%]|\$([A-Za-z_$][\w$]*(?:\.[\w$]+)*|#|\d+(?:\.[\w$]+)*)/g, (m, key) => {
        if (key === '#') return isRow ? String(index) : m;
        if (key !== undefined) {
            const parts = key.split('.');
            const isIndex = /^\d+$/.test(parts[0]);
            if (isIndex ? !vitest : !isRow) return m;
            let v = isIndex ? args : args[0];
            for (const p of parts) {
                if (v === null || v === undefined || !(p in Object(v))) return m;
                v = v[p];
            }
            return typeof v === 'string' && !vitest ? v : text(v);
        }
        if (m === '%%') return '%';
        if (m === '%#') return String(index);
        if (m === '%$') return String(index + 1);
        if (i >= args.length) return m;
        const v = args[i++];
        const number = (f) => (typeof v === 'bigint' ? `${v}n` : typeof v === 'symbol' ? 'NaN' : String(f(v)));
        if (m === '%d') return number(Number);
        if (m === '%i') return number(parseInt);
        if (m === '%f') return number(parseFloat);
        if (m === '%j') return JSON.stringify(v);
        if (m === '%s') return typeof v === 'string' ? v : text(v);
        return text(v);
    });
}

const labelOf = (name) => (typeof name === 'function' || (name !== null && typeof name === 'object' && typeof name.name === 'string') ? name.name : String(name));
const timeoutOf = (options) => (typeof options === 'number' ? options : options !== null && typeof options === 'object' ? options.timeout : undefined);

function outsideTest(what) {
    if (state.currentFile === undefined && !state.preloading) throw new Error(`Cannot use ${what} outside of the test runner. Run "bun test" to run tests.`);
    if (state.current === null) throw new Error(`Cannot call ${what}() inside a test. Call it inside describe() instead.`);
}

/// The line of the call in the test file, for the JUnit report.
const lineOfCall = () => (state.wantLines ? require('internal/test_snapshots').callSite(new Error().stack)?.line : undefined);

function register(flags, name, a, b) {
    const what = 'test';
    const fn = typeof a === 'function' ? a : typeof b === 'function' ? b : undefined;
    let options = typeof a === 'function' ? b : a;
    options = typeof options === 'number' ? { timeout: options } : options !== null && typeof options === 'object' ? options : {};
    if (fn === undefined) {
        if (flags.vitest) flags = { ...flags, todo: true };
        else if (!flags.skip && !flags.todo) throw new Error(`${flags.rows ? 'test.each()' : what} expects a function as the second argument`);
    }
    outsideTest(what);
    if (flags.vitest) {
        // The options work as the modifiers do.
        flags = { ...flags };
        for (const k of ['skip', 'only', 'todo', 'fails', 'concurrent']) if (options[k] !== undefined) flags[k] = options[k];
        if (options.sequential) flags.concurrent = false;
    }
    if (options.retry && options.repeats && !flags.vitest) throw new Error('test(): Cannot set both retry and repeats');
    if (flags.only) onlyUsed();
    const line = lineOfCall();
    const add = (title, args) => state.current.children.push({
        kind: 'test', name: title, fn, args, flags, parent: state.current, timeout: options.timeout,
        line, retry: typeof options.retry === 'object' && options.retry !== null ? options.retry.count : options.retry, repeats: options.repeats, task: null,
        // What the callback takes after the row: the context, a done function, or nothing.
        takes: flags.fixtures !== null || flags.vitest || flags.rows?.spread === false ? (flags.rows?.spread ? 'nothing' : 'context') : 'done',
    });
    each(flags, labelOf(name), add);
}
/// `add` for each row of a table, or once.
function each(flags, title, add) {
    if (flags.rows === null) return add(title, []);
    flags.rows.list.forEach((row, index) => {
        const args = Array.isArray(row) ? row : [row];
        add(titleOf(title, args, index, flags.vitest), flags.rows.spread ? args : [row]);
    });
}
function onlyUsed() {
    if (state.ci) throw new Error(".only is disabled in CI environments to prevent accidentally skipping tests. To override, set the environment variable CI=false.");
    state.onlyUsed = true;
}

function group(flags, name, a, b) {
    outsideTest('describe');
    if (typeof name === 'function' && typeof a !== 'function') { b = undefined; a = name; name = /^class\b/.test(Function.prototype.toString.call(name)) ? name.name : ''; }
    const fn = typeof a === 'function' ? a : typeof b === 'function' ? b : undefined;
    const given = typeof a === 'function' ? b : a;
    if (fn === undefined && !flags.skip && !flags.todo && !flags.vitest) throw new Error('describe expects a function as the second argument');
    let options = {};
    if (flags.vitest) {
        options = typeof given === 'number' ? { timeout: given } : given || {};
        flags = { ...flags };
        for (const k of ['skip', 'only', 'todo', 'concurrent', 'shuffle', 'fails']) if (options[k] !== undefined) flags[k] = options[k];
        if (options.sequential) flags.concurrent = false;
        if (fn === undefined) flags.todo = true;
    }
    if (flags.only) onlyUsed();
    if (flags.shuffle) state.shuffled = true;
    const line = lineOfCall();
    each(flags, labelOf(name), (title, args) => {
        const suite = state.makeSuite(title, state.current, flags);
        suite.options = options;
        suite.line = line;
        suite.fn = fn === undefined ? undefined : () => fn(...args);
        state.current.children.push(suite);
    });
}

/// The functions of a chain: `test.skip`, `test.concurrent.each(table)` and so on. Each is made when it is asked for.
function makeChain(call, modifiers, extra) {
    const proto = Object.create(Function.prototype);
    const make = (flags) => {
        const t = function (...args) { return call(flags, ...args); };
        Object.setPrototypeOf(t, proto);
        Object.defineProperty(t, kFlags, { value: flags });
        return t;
    };
    const define = (name, get) => Object.defineProperty(proto, name, { get() { return get(this[kFlags], this, make); }, configurable: true });
    for (const [name, more] of Object.entries(modifiers)) {
        define(name, (flags) => make({ ...flags, ...more }));
        // `skipIf(condition)` and the like.
        if (!['only', 'fails', 'sequential', 'shuffle'].includes(name)) define(name + 'If', (flags, t) => (condition) => (condition ? make({ ...flags, ...more }) : t));
    }
    define('if', (flags, t) => (condition) => (condition ? t : make({ ...flags, skip: true })));
    define('runIf', (flags, t) => t.if);
    define('each', (flags) => (table, ...values) => make({ ...flags, rows: { list: rowsOf(table, values), spread: true } }));
    define('for', (flags) => (table, ...values) => make({ ...flags, rows: { list: rowsOf(table, values), spread: false } }));
    for (const [name, get] of Object.entries(extra)) define(name, get);
    return make;
}

function makeApi(vitest) {
    const base = { vitest, skip: false, todo: false, only: false, failing: false, fails: false, concurrent: undefined, shuffle: undefined, rows: null, fixtures: null };

    /// A hook of the block that is open. `set`: the fixtures of the `test` it was called on.
    const hook = (kind, set = null) => ({ [kind](fn, options) {
        if (typeof fn !== 'function') throw new Error(`${kind}() expects a function as the first argument`);
        if (state.current === null) {
            // While a test runs: vitest registers it for nothing; afterAll() of bun:test runs after the test.
            if (vitest) return;
            if (kind !== 'afterAll') outsideTest(kind);
            state.running().lateHooks.push({ kind, fn, timeout: timeoutOf(options), vitest, fixtures: set });
            return;
        }
        state.current[kind].push({ kind, fn, timeout: timeoutOf(options), vitest, fixtures: set });
    } })[kind];
    const kHooks = ['beforeAll', 'afterAll', 'beforeEach', 'afterEach', 'aroundEach', 'aroundAll'];
    const hooks = Object.fromEntries(kHooks.map((kind) => [kind, hook(kind)]));

    const makeDescribe = makeChain(group, {
        only: { only: true }, skip: { skip: true }, todo: { todo: true }, concurrent: { concurrent: true }, serial: { concurrent: false }, sequential: { concurrent: false },
        shuffle: { shuffle: true },
    }, {});
    const describe = makeDescribe(base);

    const extra = {
        extend: (flags, t, make) => (...given) => make({ ...flags, fixtures: fixtures.extend(flags.fixtures, given) }),
        override: (flags, t) => (...given) => { fixtures.override(state.current, flags.fixtures, given); return t; },
        describe: () => describe,
        suite: () => describe,
    };
    extra.scoped = extra.override;
    for (const kind of kHooks) extra[kind] = (flags) => (flags.fixtures === null ? hooks[kind] : hook(kind, flags.fixtures));
    const test = makeChain(register, {
        only: { only: true }, skip: { skip: true }, todo: { todo: true }, failing: { failing: true }, fails: { fails: true }, concurrent: { concurrent: true },
        serial: { concurrent: false }, sequential: { concurrent: false },
    }, extra)(base);

    /// A callback for the end of the test that runs.
    const atEnd = (what, list) => (fn, options) => {
        const rec = state.running();
        if (typeof fn !== 'function') throw new Error(`${what}() expects a function as the first argument`);
        if (rec.task === null) throw new Error(`Cannot call ${what}() outside of a test. It can only be called inside a test.`);
        if (rec.concurrent && !vitest) throw new Error(`Cannot call ${what}() here. It cannot be called inside a concurrent test. Use test.serial or remove test.concurrent.`);
        rec[list].push({ fn, timeout: timeoutOf(options), vitest });
    };
    return { test, describe, ...hooks, onTestFinished: atEnd('onTestFinished', 'finished'), onTestFailed: atEnd('onTestFailed', 'failed') };
}

module.exports = { makeApi, timeoutOf };
