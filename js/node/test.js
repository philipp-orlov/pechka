// node:test on bun:test's runner, as Bun has it: a top-level test or suite is one of bun:test's; a subtest runs inside its
// parent's function and is not counted by itself. Outside `pechka test` the registering functions throw.
'use strict';

const bunTest = require('bun/test');
const { makeError, notImplemented } = require('internal/errors');

function needRunner(what) {
    if (!bunTest._state.currentFile) throw new Error(`Cannot use ${what} outside of the test runner. Run "bun test" to run tests.`);
}
function failure(message, failureType) {
    const e = makeError(Error, 'ERR_TEST_FAILURE', message);
    if (failureType) e.failureType = failureType;
    return e;
}

// ---- suites: the hooks that run around each test, kept here so that a hook gets the test's context ----
function makeSuite(parent, name) { return { parent, name, beforeEach: [], afterEach: [] }; }
let suite = makeSuite(null, '');  // the one being registered
let running = null;  // the state of the test whose function runs

/// (name?, options?, fn?) in any of the forms node:test takes.
function args(name, options, fn) {
    if (typeof name === 'function') { fn = name; options = undefined; name = fn.name || '<anonymous>'; }
    else if (name !== null && typeof name === 'object') { fn = options; options = name; name = (typeof fn === 'function' && fn.name) || '<anonymous>'; }
    if (typeof options === 'function') { fn = options; options = undefined; }
    return [String(name), options || {}, fn];
}

/// Calls a test or hook function with its context; one that takes a second parameter ends by that callback.
function invoke(fn, context) {
    if (fn.length < 2) return fn.call(context, context);
    return new Promise((resolve, reject) => {
        const r = fn.call(context, context, (err) => (err ? reject(err) : resolve()));
        if (r && typeof r.then === 'function') r.then(undefined, reject);
    });
}
async function runHooks(list, context) { for (const h of list) await invoke(h, context); }
function chainOf(s) { const chain = []; for (; s; s = s.parent) chain.unshift(s); return chain; }

class TestContext {
    #state;
    constructor(state) { this.#state = state; }
    get signal() { return this.#state.abort.signal; }
    get name() { return this.#state.name; }
    get fullName() { return this.#state.fullName; }
    get filePath() { return this.#state.file; }
    get error() { return this.#state.error; }
    get passed() { return this.#state.passed; }
    get attempt() { return 0; }
    get workerId() { return undefined; }
    get tags() { return []; }
    diagnostic(message) { console.log(message); }
    plan(count) { this.#state.plan = { expected: count, actual: 0 }; }
    get assert() { return this.#state.assert || (this.#state.assert = makeAssert(this.#state)); }
    get mock() { return this.#state.mock || (this.#state.mock = new MockTracker()); }
    runOnly(value) { throw notImplemented('runOnly()'); }
    skip(message) { if (!this.#state.parent) bunTest._state.outcome = 'skip'; }
    todo(message) { if (!this.#state.parent && !bunTest._state.outcome) bunTest._state.outcome = 'todo'; }
    before(fn) { return invoke(fn, this); }
    after(fn) { this.#state.after.push(fn); }
    beforeEach(fn) { this.#state.suite.beforeEach.push(fn); }
    afterEach(fn) { this.#state.suite.afterEach.push(fn); }
    async waitFor(condition, options = {}) {
        const { interval = 50, timeout = 1000 } = options;
        const end = Date.now() + timeout;
        for (;;) {
            try { return await condition(); } catch (e) {
                if (Date.now() >= end) throw failure('waitFor() timed out', undefined);
            }
            await new Promise((r) => setTimeout(r, interval));
        }
    }
    test(name, options, fn) { return subtest(this.#state, name, options, fn); }
    describe(name, options, fn) { return subtest(this.#state, name, options, fn); }
}

function makeState(name, parent, inSuite) {
    const above = parent ? [parent.fullName] : chainOf(inSuite).map((s) => s.name).filter((n) => n !== '');
    return {
        name, fullName: above.concat(name).join(' > '), file: bunTest._state.currentFile, abort: new AbortController(),
        error: null, passed: false, plan: null, assert: null, mock: null, after: [], failedSubtests: 0, parent,
        suite: makeSuite(inSuite, ''),  // the hooks of its subtests
    };
}

/// Runs a test's function to its end: hooks, the function, the plan, its `after` hooks.
async function execute(state, fn, options, hooksOf) {
    const context = state.context = new TestContext(state);
    const before = running;
    running = state;
    const chain = chainOf(hooksOf);
    let error = null;
    try {
        for (const s of chain) await runHooks(s.beforeEach, context);
        let work = Promise.resolve(invoke(fn, context));
        if (options.timeout !== undefined && Number.isFinite(options.timeout)) {
            let timer;
            work = Promise.race([work, new Promise((_, reject) => {
                timer = setTimeout(() => reject(failure(`test timed out after ${options.timeout}ms`, 'testTimeoutFailure')), options.timeout);
            })]).finally(() => clearTimeout(timer));
        }
        await work;
        if (state.plan && state.plan.actual !== state.plan.expected)
            throw failure(`plan expected ${state.plan.expected} assertions but received ${state.plan.actual}`);
        if (state.failedSubtests) throw failure(`${state.failedSubtests} subtest${state.failedSubtests > 1 ? 's' : ''} failed`, 'subtestsFailed');
    } catch (e) {
        error = e;
    }
    state.error = error;
    state.passed = error === null;
    try {
        for (const s of chain.reverse()) await runHooks(s.afterEach, context);
        await runHooks(state.after, context);
    } catch (e) {
        if (!error) error = e;
    }
    state.abort.abort();
    running = before;
    if (error) throw error;
}

async function subtest(parent, name, options, fn) {
    [name, options, fn] = args(name, options, fn);
    if (options.skip || options.todo || typeof fn !== 'function') return;
    try {
        await execute(makeState(name, parent, parent.suite), fn, options, parent.suite);
    } catch (e) {
        parent.failedSubtests++;
        console.error(e);
    }
}

function makeTest(mode, what) {
    return function test(name, options, fn) {
        if (running) return subtest(running, name, options, fn);
        needRunner(what);
        [name, options, fn] = args(name, options, fn);
        const how = mode || (options.skip ? 'skip' : options.todo ? 'todo' : options.only ? 'only' : 'run');
        const inSuite = suite;
        return new Promise((resolve) => {
            if (how === 'todo') { bunTest.test.todo(name); return resolve(); }
            if (typeof fn !== 'function') fn = () => {};
            const register = how === 'run' ? bunTest.test : bunTest.test[how];
            // (A timeout the test gives is kept here: its error is node:test's.)
            register(name, () => execute(makeState(name, null, inSuite), fn, options, inSuite).finally(resolve),
                options.timeout !== undefined ? { timeout: Infinity } : undefined);
            if (how === 'skip') resolve();
        });
    };
}

function makeDescribe(mode, what) {
    return function describe(name, options, fn) {
        if (running) return subtest(running, name, options, fn);
        needRunner(what);
        [name, options, fn] = args(name, options, fn);
        const how = mode || (options.skip ? 'skip' : options.todo ? 'todo' : options.only ? 'only' : 'run');
        // (A skipped suite's function is not called, and its tests are not counted.)
        if (how === 'skip') return Promise.resolve();
        const register = how === 'run' ? bunTest.describe : bunTest.describe[how];
        const parent = suite;  // (bun:test calls the function once the file has run)
        register(name, () => {
            const outer = suite;
            suite = makeSuite(parent, name);
            try { return typeof fn === 'function' ? fn() : undefined; } finally { suite = outer; }
        });
        return Promise.resolve();
    };
}

const test = makeTest(null, 'test');
test.skip = makeTest('skip', 'test.skip');
test.todo = makeTest('todo', 'test.todo');
test.only = makeTest('only', 'test');
const describe = makeDescribe(null, 'describe');
describe.skip = makeDescribe('skip', 'describe.skip');
describe.todo = makeDescribe('todo', 'describe.todo');
describe.only = makeDescribe('only', 'describe');

/// A hook of bun:test's that runs `fn` with a context of the suite.
function hookAll(register, what) {
    return function (fn, options) {
        needRunner(what);
        const state = makeState('', null, suite);
        register(() => invoke(fn, new TestContext(state)));
    };
}
const before = hookAll(bunTest.beforeAll, 'beforeAll()');
const after = hookAll(bunTest.afterAll, 'afterAll()');
function beforeEach(fn, options) { suite.beforeEach.push(fn); }
function afterEach(fn, options) { suite.afterEach.push(fn); }

// ---- assert: node:assert, with the snapshot functions; a test's own counts the calls for its plan ----
function makeAssert(state) {
    const assert = require('node/assert');
    const out = {};
    for (const k of Object.keys(assert)) {
        if (typeof assert[k] !== 'function' || k === 'AssertionError' || k === 'strict' || k === 'CallTracker') continue;
        out[k] = !state || k === 'Assert' ? assert[k] : function (...a) {
            if (state.plan) state.plan.actual++;
            return assert[k](...a);
        };
    }
    out.fileSnapshot = function fileSnapshot(value, path) { throw notImplemented('fileSnapshot()'); };
    out.snapshot = function snapshot(value) { throw notImplemented('snapshot()'); };
    if (!state) out.register = function register(name, fn) { throw notImplemented('assert.register()'); };
    return out;
}

// ---- mock ----
const kNext = Symbol('next'), kTrack = Symbol('track');
class MockFunctionContext {
    #calls = [];
    #once = new Map();  // call number -> the implementation of that call alone
    #implementation;
    #restore;
    #times;
    constructor(implementation, restore, times) {
        this.#implementation = implementation;
        this.#restore = restore;
        this.#times = times;
    }
    get calls() { return this.#calls.slice(); }
    callCount() { return this.#calls.length; }
    mockImplementation(implementation) { this.#implementation = implementation; }
    mockImplementationOnce(implementation, onCall) {
        this.#once.set(onCall === undefined ? this.#calls.length : onCall, implementation);
    }
    resetCalls() { this.#calls = []; }
    restore() {
        const r = this.#restore;
        if (!r) return;
        if (r.descriptor) Object.defineProperty(r.object, r.name, r.descriptor);
        else if (r.object) delete r.object[r.name];
        else this.#implementation = r.original;
        this.#restore = undefined;
    }
    [kNext]() {
        const n = this.#calls.length;
        const impl = this.#once.get(n) || this.#implementation;
        this.#once.delete(n);
        if (n + 1 === this.#times) this.restore();
        return impl;
    }
    [kTrack](call) { this.#calls.push(call); }
}

class MockPropertyContext {
    #object; #name; #value; #descriptor; #accesses = []; #once = new Map();
    constructor(object, name, value) {
        this.#object = object;
        this.#name = name;
        this.#value = arguments.length > 2 ? value : object[name];
        this.#descriptor = Object.getOwnPropertyDescriptor(object, name);
        Object.defineProperty(object, name, {
            configurable: true, enumerable: this.#descriptor.enumerable,
            get: () => {
                const n = this.#accesses.length;
                const value_ = this.#once.has(n) ? this.#once.get(n) : this.#value;
                this.#once.delete(n);
                this.#accesses.push({ type: 'get', value: value_, stack: new Error() });
                return value_;
            },
            set: (v) => { this.#accesses.push({ type: 'set', value: v, stack: new Error() }); this.#value = v; },
        });
    }
    get accesses() { return this.#accesses.slice(); }
    accessCount() { return this.#accesses.length; }
    mockImplementation(value) { this.#value = value; }
    mockImplementationOnce(value, onAccess) { this.#once.set(onAccess === undefined ? this.#accesses.length : onAccess, value); }
    resetAccesses() { this.#accesses = []; }
    restore() { Object.defineProperty(this.#object, this.#name, this.#descriptor); }
}

/// Timers a test moves by hand: setTimeout, setInterval, setImmediate and Date.
class MockTimers {
    #real = null;
    #now = 0;
    #timers = [];
    #nextId = 1;
    enable(options = {}) {
        if (this.#real) throw makeError(Error, 'ERR_INVALID_STATE', 'Invalid state: MockTimers is already enabled!');
        const apis = options.apis || ['setInterval', 'setTimeout', 'setImmediate', 'Date'];
        this.#now = options.now instanceof Date ? options.now.getTime() : options.now || 0;
        this.#real = {};
        const add = (fn, delay, args, repeat) => {
            const t = { id: this.#nextId++, fn, args, at: this.#now + Math.max(delay || 0, repeat ? 1 : 0), every: repeat ? Math.max(delay || 1, 1) : 0 };
            this.#timers.push(t);
            return t.id;
        };
        const clear = (id) => { this.#timers = this.#timers.filter((t) => t.id !== id); };
        const fakes = {
            setTimeout: [['setTimeout', (fn, delay, ...a) => add(fn, delay, a, false)], ['clearTimeout', clear]],
            setInterval: [['setInterval', (fn, delay, ...a) => add(fn, delay, a, true)], ['clearInterval', clear]],
            setImmediate: [['setImmediate', (fn, ...a) => add(fn, 0, a, false)], ['clearImmediate', clear]],
        };
        for (const api of apis) {
            if (api === 'Date') {
                const Real = Date, self = this;
                this.#real.Date = Real;
                const Fake = function Date(...a) {
                    if (!new.target) return new Real(self.#now).toString();
                    return a.length ? new Real(...a) : new Real(self.#now);
                };
                Fake.prototype = Real.prototype;
                Fake.now = () => this.#now;
                Fake.parse = Real.parse;
                Fake.UTC = Real.UTC;
                globalThis.Date = Fake;
                continue;
            }
            if (!fakes[api]) throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.apis' option ${api} is not supported. Received '${api}'`);
            for (const [name, fake] of fakes[api]) { this.#real[name] = globalThis[name]; globalThis[name] = fake; }
        }
    }
    tick(milliseconds = 1) {
        if (!this.#real) throw makeError(Error, 'ERR_INVALID_STATE', 'Invalid state: You should enable MockTimers first by calling the .enable function');
        const end = this.#now + milliseconds;
        for (;;) {
            let next = null;
            for (const t of this.#timers) if (t.at <= end && (next === null || t.at < next.at)) next = t;
            if (!next) break;
            this.#now = next.at;
            if (next.every) next.at += next.every;
            else this.#timers.splice(this.#timers.indexOf(next), 1);
            next.fn(...next.args);
        }
        this.#now = end;
    }
    setTime(milliseconds) { this.#now = milliseconds; }
    runAll() {
        if (!this.#real) throw makeError(Error, 'ERR_INVALID_STATE', 'Invalid state: You should enable MockTimers first by calling the .enable function');
        let last = this.#now;
        for (const t of this.#timers) if (t.at > last) last = t.at;
        this.tick(last - this.#now);
    }
    reset() {
        if (!this.#real) return;
        for (const name of Object.keys(this.#real)) globalThis[name] = this.#real[name];
        this.#real = null;
        this.#timers = [];
    }
}

class MockTracker {
    #mocks = [];
    #timers = null;
    fn(original = function () {}, implementation = original, options = {}) {
        if (original !== null && typeof original === 'object') { options = original; original = function () {}; implementation = original; }
        else if (implementation !== null && typeof implementation === 'object') { options = implementation; implementation = original; }
        const context = new MockFunctionContext(implementation, { original }, options.times === undefined ? Infinity : options.times);
        return this.#setup(context, original);
    }
    method(object, name, implementation, options = {}) {
        if (implementation !== null && typeof implementation === 'object') { options = implementation; implementation = undefined; }
        let holder = object, descriptor;
        for (; holder && !(descriptor = Object.getOwnPropertyDescriptor(holder, name)); holder = Object.getPrototypeOf(holder));
        const original = descriptor && (options.getter ? descriptor.get : options.setter ? descriptor.set : descriptor.value);
        if (typeof original !== 'function')
            throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'methodName' must be a method. Received ${require('node/util').inspect(name)}`);
        const own = Object.getOwnPropertyDescriptor(object, name);
        const context = new MockFunctionContext(implementation || original, { object, name, descriptor: own }, options.times === undefined ? Infinity : options.times);
        const mock = this.#setup(context, original);
        const replaced = { configurable: true, enumerable: descriptor.enumerable };
        if (options.getter) { replaced.get = mock; replaced.set = descriptor.set; }
        else if (options.setter) { replaced.get = descriptor.get; replaced.set = mock; }
        else { replaced.writable = descriptor.writable; replaced.value = mock; }
        Object.defineProperty(object, name, replaced);
        return mock;
    }
    getter(object, name, implementation, options) { return this.method(object, name, implementation, { ...options, getter: true }); }
    setter(object, name, implementation, options) { return this.method(object, name, implementation, { ...options, setter: true }); }
    property(object, name, value) {
        const context = arguments.length > 2 ? new MockPropertyContext(object, name, value) : new MockPropertyContext(object, name);
        this.#mocks.push(context);
        return new Proxy(object, { get: (target, key) => (key === 'mock' ? context : Reflect.get(target, key)) });
    }
    get timers() { return this.#timers || (this.#timers = new MockTimers()); }
    reset() {
        this.restoreAll();
        if (this.#timers) this.#timers.reset();
        this.#mocks = [];
    }
    restoreAll() { for (const context of this.#mocks) context.restore(); }
    module(specifier, options) { throw notImplemented('mock.module()'); }
    #setup(context, original) {
        this.#mocks.push(context);
        return new Proxy(original, {
            apply(target, thisArg, argList) {
                const fn = context[kNext]();
                let result, error;
                try {
                    result = Reflect.apply(fn, thisArg, argList);
                    return result;
                } catch (e) {
                    error = e;
                    throw e;
                } finally {
                    context[kTrack]({ arguments: argList, error, result, stack: new Error(), target: undefined, this: thisArg });
                }
            },
            construct(target, argList, newTarget) {
                const fn = context[kNext]();
                let result, error;
                try {
                    result = Reflect.construct(fn, argList, newTarget);
                    return result;
                } catch (e) {
                    error = e;
                    throw e;
                } finally {
                    context[kTrack]({ arguments: argList, error, result, stack: new Error(), target, this: result });
                }
            },
            get(target, key, receiver) { return key === 'mock' ? context : Reflect.get(target, key, receiver); },
        });
    }
}

const mock = new MockTracker();
const assert = makeAssert(null);
const snapshot = {
    setDefaultSnapshotSerializer(serializers) { throw notImplemented('setDefaultSnapshotSerializer()'); },
    setResolveSnapshotPath(fn) { throw notImplemented('setResolveSnapshotPath()'); },
};
function run(options) { throw notImplemented('node:test run()'); }
function getTestContext() { return running ? running.context : undefined; }

module.exports = Object.assign(test, {
    test, it: test, describe, suite: describe, before, after, beforeEach, afterEach, assert, snapshot, run, mock, getTestContext,
});
