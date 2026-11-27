// bun:test (match-bun.md T14-04): describe, test, hooks, expect with Jest's matchers, mock and spyOn. The runner
// (internal/test_runner.js) collects what a file registers, then runs it.
'use strict';

const { inspect } = require('internal/inspect');
const { deepEqual } = require('internal/deep_equal');

// ---- the tree a file registers ----
function makeSuite(name, parent, mode) {
    return { name, parent, mode, children: [], beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] };
}
const state = {
    root: makeSuite('', null, 'run'),
    current: null,
    expectCalls: 0,
    assertionsExpected: null,
    hasAssertions: false,
    onlyUsed: false,
    defaultTimeout: 5000,
    finishedHooks: null,
};
state.current = state.root;

function resetFile() {
    state.root = makeSuite('', null, 'run');
    state.current = state.root;
    state.onlyUsed = false;
}

function register(kind, name, fn, options, mode) {
    if (typeof options === 'number') options = { timeout: options };
    if (mode === 'only') state.onlyUsed = true;
    state.current.children.push({ kind, name: String(name), fn, timeout: options && options.timeout, mode, parent: state.current,
        retry: options && options.retry, repeats: options && options.repeats });
}

function makeTest(mode) {
    const t = (name, fn, options) => register('test', name, fn, options, mode);
    return t;
}
const test = makeTest('run');
test.only = makeTest('only');
test.skip = makeTest('skip');
test.todo = (name, fn) => register('test', name, fn, undefined, 'todo');
test.failing = makeTest('failing');
test.concurrent = makeTest('run');
test.serial = makeTest('run');
test.if = (cond) => (cond ? test : test.skip);
test.skipIf = (cond) => (cond ? test.skip : test);
test.todoIf = (cond) => (cond ? test.todo : test);
test.each = (table) => eachOf(table, test);
test.only.each = (table) => eachOf(table, test.only);
test.skip.each = (table) => eachOf(table, test.skip);

function formatTitle(title, args, index) {
    let i = 0;
    let out = String(title).replace(/%[sdifjoOp#%]/g, (m) => {
        if (m === '%%') return '%';
        if (m === '%#') return String(index);
        const a = args[i++];
        if (m === '%d' || m === '%i') return String(Math.trunc(Number(a)));
        if (m === '%f') return String(Number(a));
        if (m === '%s') return typeof a === 'string' ? a : inspect(a);
        return inspect(a);
    });
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]))
        out = out.replace(/\$([A-Za-z_][\w.]*)/g, (m, key) => inspect(key.split('.').reduce((o, k) => (o == null ? o : o[k]), args[0])));
    return out;
}
function eachOf(table, register_) {
    return (title, fn, options) => {
        table.forEach((row, index) => {
            const args = Array.isArray(row) ? row : [row];
            register_(formatTitle(title, args, index), (...rest) => fn(...args, ...rest), options);
        });
    };
}

function makeDescribe(mode) {
    return (name, fn) => {
        if (typeof name === 'function') { fn = name; name = name.name || ''; }
        if (mode === 'only') state.onlyUsed = true;
        const suite = makeSuite(String(name), state.current, mode);
        suite.kind = 'describe';
        state.current.children.push(suite);
        const parent = state.current;
        state.current = suite;
        try {
            if (typeof fn === 'function') {
                const r = fn();
                if (r && typeof r.then === 'function') suite.pendingSetup = r;
            }
        } finally {
            state.current = parent;
        }
    };
}
const describe = makeDescribe('run');
describe.only = makeDescribe('only');
describe.skip = makeDescribe('skip');
describe.todo = makeDescribe('todo');
describe.if = (cond) => (cond ? describe : describe.skip);
describe.skipIf = (cond) => (cond ? describe.skip : describe);
describe.each = (table) => (title, fn) => table.forEach((row, index) => {
    const args = Array.isArray(row) ? row : [row];
    describe(formatTitle(title, args, index), () => fn(...args));
});

const hook = (kind) => (fn, timeout) => state.current[kind].push({ fn, timeout });
const beforeAll = hook('beforeAll');
const afterAll = hook('afterAll');
const beforeEach = hook('beforeEach');
const afterEach = hook('afterEach');
function onTestFinished(fn) { if (state.finishedHooks) state.finishedHooks.push(fn); }

// ---- expect ----
class ExpectError extends Error {
    constructor(message, matcherName) {
        super(message);
        this.name = 'Error';
        this.matcherResult = { pass: false, message };
        this.matcherName = matcherName;
    }
}

const kAsymmetric = Symbol('asymmetric');
class Asymmetric {
    constructor(name, check, describeText) {
        this[kAsymmetric] = true;
        this._name = name;
        this.asymmetricMatch = check;
        this._describe = describeText;
    }
    toString() { return this._describe; }
    [Symbol.for('nodejs.util.inspect.custom')]() { return this._describe; }
}

/// Equality with asymmetric matchers anywhere inside; `strict` checks prototypes and undefined properties.
function equals(a, b, strict) {
    if (b !== null && typeof b === 'object' && b[kAsymmetric]) return b.asymmetricMatch(a);
    if (a !== null && typeof a === 'object' && a[kAsymmetric]) return a.asymmetricMatch(b);
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (strict && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (a instanceof Date || a instanceof RegExp || a instanceof Map || a instanceof Set || ArrayBuffer.isView(a) || a instanceof Error) {
        if (!(a instanceof Map) && !(a instanceof Set)) return deepEqual(a, b, true);
        if (a.size !== b.size) return false;
        if (a instanceof Set) { for (const v of a) if (![...b].some((w) => equals(v, w, strict))) return false; return true; }
        for (const [k, v] of a) if (!b.has(k) || !equals(v, b.get(k), strict)) return false;
        return true;
    }
    const keys = (o) => Object.keys(o).filter((k) => strict || o[k] !== undefined);
    const ka = keys(a), kb = keys(b);
    if (ka.length !== kb.length) return false;
    if (Array.isArray(a) && a.length !== b.length) return false;
    for (const k of ka) {
        if (!Object.prototype.hasOwnProperty.call(b, k) && !(b[k] === undefined && !strict)) return false;
        if (!equals(a[k], b[k], strict)) return false;
    }
    return true;
}

function matchObject(actual, expected) {
    if (expected !== null && typeof expected === 'object' && expected[kAsymmetric]) return expected.asymmetricMatch(actual);
    if (typeof expected !== 'object' || expected === null) return equals(actual, expected, false);
    if (typeof actual !== 'object' || actual === null) return false;
    if (Array.isArray(expected)) {
        return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matchObject(actual[i], e));
    }
    return Object.keys(expected).every((k) => k in actual && matchObject(actual[k], expected[k]));
}

const fmt = (v) => inspect(v, { depth: 5 });

function makeExpect() {
    function expect(actual, customMessage) {
        state.expectCalls++;
        return makeMatchers(actual, false, null, customMessage);
    }
    expect.any = (Ctor) => new Asymmetric('Any', (v) => v != null && (Object(v) instanceof Ctor || (Ctor === Number && typeof v === 'number') ||
        (Ctor === String && typeof v === 'string') || (Ctor === Boolean && typeof v === 'boolean') || (Ctor === Function && typeof v === 'function') ||
        (Ctor === Symbol && typeof v === 'symbol') || (Ctor === BigInt && typeof v === 'bigint')), `Any<${Ctor.name}>`);
    expect.anything = () => new Asymmetric('Anything', (v) => v !== null && v !== undefined, 'Anything');
    expect.arrayContaining = (arr) => new Asymmetric('ArrayContaining', (v) => Array.isArray(v) && arr.every((e) => v.some((x) => equals(x, e))), `ArrayContaining ${fmt(arr)}`);
    expect.objectContaining = (obj) => new Asymmetric('ObjectContaining', (v) => v !== null && typeof v === 'object' && Object.keys(obj).every((k) => equals(v[k], obj[k])), `ObjectContaining ${fmt(obj)}`);
    expect.stringContaining = (s) => new Asymmetric('StringContaining', (v) => typeof v === 'string' && v.includes(s), `StringContaining ${fmt(s)}`);
    expect.stringMatching = (re) => new Asymmetric('StringMatching', (v) => typeof v === 'string' && (re instanceof RegExp ? re.test(v) : v.includes(re)), `StringMatching ${re}`);
    expect.closeTo = (n, digits = 2) => new Asymmetric('CloseTo', (v) => typeof v === 'number' && Math.abs(v - n) < 10 ** -digits / 2, `NumberCloseTo ${n}`);
    expect.not = {
        arrayContaining: (arr) => new Asymmetric('NotArrayContaining', (v) => !expect.arrayContaining(arr).asymmetricMatch(v), `NotArrayContaining ${fmt(arr)}`),
        objectContaining: (obj) => new Asymmetric('NotObjectContaining', (v) => !expect.objectContaining(obj).asymmetricMatch(v), `NotObjectContaining ${fmt(obj)}`),
        stringContaining: (s) => new Asymmetric('NotStringContaining', (v) => !expect.stringContaining(s).asymmetricMatch(v), `NotStringContaining ${fmt(s)}`),
        stringMatching: (re) => new Asymmetric('NotStringMatching', (v) => !expect.stringMatching(re).asymmetricMatch(v), `NotStringMatching ${re}`),
    };
    expect.assertions = (n) => { state.assertionsExpected = n; };
    expect.hasAssertions = () => { state.hasAssertions = true; };
    expect.extend = (matchers) => { Object.assign(customMatchers, matchers); };
    expect.unreachable = (message) => { throw new ExpectError(message || 'reached unreachable code', 'unreachable'); };
    return expect;
}
const customMatchers = {};

function makeMatchers(actual, negated, promiseMode, customMessage) {
    const self = {};
    const fail = (name, message) => {
        const text = (customMessage ? customMessage + '\n\n' : '') + message;
        throw new ExpectError(text, name);
    };
    const head = (name, expectedArg = 'expected') => `expect(received).${negated ? 'not.' : ''}${name}(${expectedArg})`;
    const check = (name, pass, message) => {
        if (pass === negated) fail(name, message());
    };
    const def = (name, fn) => {
        self[name] = (...args) => {
            if (promiseMode) {
                return Promise.resolve(actual).then(
                    (v) => {
                        if (promiseMode === 'rejects') fail(name, `${head(name)}\n\nReceived promise resolved instead of rejected\nResolved to value: ${fmt(v)}`);
                        return makeMatchers(v, negated, null, customMessage)[name](...args);
                    },
                    (e) => {
                        if (promiseMode === 'resolves') fail(name, `${head(name)}\n\nReceived promise rejected instead of resolved\nRejected to value: ${fmt(e)}`);
                        return makeMatchers(e, negated, null, customMessage)[name](...args);
                    });
            }
            return fn(...args);
        };
    };
    def('toBe', (expected) => check('toBe', Object.is(actual, expected), () =>
        `${head('toBe')}\n\nExpected: ${negated ? 'not ' : ''}${fmt(expected)}\nReceived: ${fmt(actual)}` +
        (!negated && equals(actual, expected, true) ? '\n\nIf this test should pass, replace "toBe" with "toEqual" or "toStrictEqual"' : '')));
    def('toEqual', (expected) => check('toEqual', equals(actual, expected, false), () =>
        `${head('toEqual')}\n\nExpected: ${negated ? 'not ' : ''}${fmt(expected)}\nReceived: ${fmt(actual)}`));
    def('toStrictEqual', (expected) => check('toStrictEqual', equals(actual, expected, true), () =>
        `${head('toStrictEqual')}\n\nExpected: ${negated ? 'not ' : ''}${fmt(expected)}\nReceived: ${fmt(actual)}`));
    const simple = (name, pass, what) => def(name, () => check(name, pass(), () => `${head(name, '')}\n\nReceived: ${fmt(actual)}${what ? '\n' + what : ''}`));
    simple('toBeNull', () => actual === null);
    simple('toBeUndefined', () => actual === undefined);
    simple('toBeDefined', () => actual !== undefined);
    simple('toBeNaN', () => Number.isNaN(actual));
    simple('toBeTruthy', () => !!actual);
    simple('toBeFalsy', () => !actual);
    simple('toBeNil', () => actual === null || actual === undefined);
    simple('toBeArray', () => Array.isArray(actual));
    simple('toBeString', () => typeof actual === 'string');
    simple('toBeNumber', () => typeof actual === 'number');
    simple('toBeBoolean', () => typeof actual === 'boolean');
    simple('toBeFunction', () => typeof actual === 'function');
    simple('toBeEmpty', () => (typeof actual === 'string' || Array.isArray(actual) ? actual.length === 0 : actual instanceof Map || actual instanceof Set ? actual.size === 0 : actual && typeof actual === 'object' ? Object.keys(actual).length === 0 : false));
    simple('toBeInteger', () => Number.isInteger(actual));
    simple('toBeFinite', () => Number.isFinite(actual));
    simple('toBePositive', () => typeof actual === 'number' && actual > 0);
    simple('toBeNegative', () => typeof actual === 'number' && actual < 0);
    const cmp = (name, op, sym) => def(name, (n) => check(name, op(actual, n), () => `${head(name)}\n\nExpected: ${negated ? 'not ' : ''}${sym} ${fmt(n)}\nReceived: ${fmt(actual)}`));
    cmp('toBeGreaterThan', (a, b) => a > b, '>');
    cmp('toBeGreaterThanOrEqual', (a, b) => a >= b, '>=');
    cmp('toBeLessThan', (a, b) => a < b, '<');
    cmp('toBeLessThanOrEqual', (a, b) => a <= b, '<=');
    def('toBeCloseTo', (n, digits = 2) => check('toBeCloseTo', Math.abs(actual - n) < 10 ** -digits / 2, () =>
        `${head('toBeCloseTo', 'expected, precision')}\n\nExpected: ${negated ? 'not ' : ''}${n}\nReceived: ${actual}`));
    def('toBeWithin', (lo, hi) => check('toBeWithin', actual >= lo && actual < hi, () => `${head('toBeWithin', 'start, end')}\n\nReceived: ${fmt(actual)}`));
    def('toBeOneOf', (list) => check('toBeOneOf', list.some((x) => equals(actual, x)), () => `${head('toBeOneOf')}\n\nReceived: ${fmt(actual)}`));
    def('toBeInstanceOf', (C) => check('toBeInstanceOf', actual instanceof C, () =>
        `${head('toBeInstanceOf')}\n\nExpected constructor: ${negated ? 'not ' : ''}${C.name}\nReceived value: ${fmt(actual)}`));
    def('toBeTypeOf', (t) => check('toBeTypeOf', typeof actual === t, () => `${head('toBeTypeOf')}\n\nExpected type: ${negated ? 'not ' : ''}${fmt(t)}\nReceived type: ${fmt(typeof actual)}`));
    def('toContain', (item) => check('toContain', typeof actual === 'string' ? actual.includes(item) : actual != null && [...actual].some((x) => Object.is(x, item)), () =>
        `${head('toContain')}\n\nExpected to ${negated ? 'not ' : ''}contain: ${fmt(item)}\nReceived: ${fmt(actual)}`));
    def('toContainEqual', (item) => check('toContainEqual', actual != null && [...actual].some((x) => equals(x, item)), () =>
        `${head('toContainEqual')}\n\nExpected to ${negated ? 'not ' : ''}contain: ${fmt(item)}\nReceived: ${fmt(actual)}`));
    def('toContainKey', (k) => check('toContainKey', actual != null && Object.prototype.hasOwnProperty.call(actual, k), () => `${head('toContainKey')}\n\nReceived: ${fmt(actual)}`));
    def('toContainKeys', (ks) => check('toContainKeys', actual != null && ks.every((k) => Object.prototype.hasOwnProperty.call(actual, k)), () => `${head('toContainKeys')}\n\nReceived: ${fmt(actual)}`));
    def('toHaveLength', (n) => check('toHaveLength', actual != null && actual.length === n, () =>
        `${head('toHaveLength')}\n\nExpected length: ${negated ? 'not ' : ''}${n}\nReceived length: ${actual == null ? actual : actual.length}`));
    def('toHaveProperty', (path, ...value) => {
        const parts = Array.isArray(path) ? path : String(path).replace(/\[(\d+)\]/g, '.$1').split('.');
        let cur = actual, found = true;
        for (const p of parts) {
            if (cur != null && (typeof cur === 'object' || typeof cur === 'function') && p in Object(cur)) cur = cur[p];
            else { found = false; break; }
        }
        const pass = found && (value.length === 0 || equals(cur, value[0]));
        check('toHaveProperty', pass, () => `${head('toHaveProperty', 'path' + (value.length ? ', value' : ''))}\n\nExpected path: ${fmt(path)}${value.length ? `\nExpected value: ${fmt(value[0])}` : ''}\nReceived: ${fmt(actual)}`);
    });
    def('toMatch', (re) => check('toMatch', typeof actual === 'string' && (re instanceof RegExp ? re.test(actual) : actual.includes(re)), () =>
        `${head('toMatch')}\n\nExpected ${re instanceof RegExp ? 'pattern' : 'substring'}: ${negated ? 'not ' : ''}${re instanceof RegExp ? re : fmt(re)}\nReceived string: ${fmt(actual)}`));
    def('toMatchObject', (obj) => check('toMatchObject', matchObject(actual, obj), () =>
        `${head('toMatchObject')}\n\nExpected: ${negated ? 'not ' : ''}${fmt(obj)}\nReceived: ${fmt(actual)}`));
    def('toEqualIgnoringWhitespace', (s) => check('toEqualIgnoringWhitespace', String(actual).replace(/\s/g, '') === String(s).replace(/\s/g, ''), () => `${head('toEqualIgnoringWhitespace')}\n\nReceived: ${fmt(actual)}`));
    def('toStartWith', (s) => check('toStartWith', typeof actual === 'string' && actual.startsWith(s), () => `${head('toStartWith')}\n\nReceived: ${fmt(actual)}`));
    def('toEndWith', (s) => check('toEndWith', typeof actual === 'string' && actual.endsWith(s), () => `${head('toEndWith')}\n\nReceived: ${fmt(actual)}`));
    def('toInclude', (s) => check('toInclude', typeof actual === 'string' && actual.includes(s), () => `${head('toInclude')}\n\nReceived: ${fmt(actual)}`));
    def('toSatisfy', (fn) => check('toSatisfy', !!fn(actual), () => `${head('toSatisfy')}\n\nReceived: ${fmt(actual)}`));
    const throwsImpl = (name) => (expected) => {
        let thrown = false, error;
        if (promiseMode === 'rejects' || (actual instanceof Error && !promiseMode && typeof actual !== 'function')) {
            thrown = true;
            error = actual;
        } else {
            if (typeof actual !== 'function') fail(name, `${head(name)}\n\nReceived value must be a function`);
            try { actual(); } catch (e) { thrown = true; error = e; }
        }
        let pass = thrown;
        let what = '';
        if (thrown && expected !== undefined) {
            const message = error && error.message !== undefined ? error.message : String(error);
            if (typeof expected === 'string') { pass = message.includes(expected); what = `\n\nExpected substring: ${fmt(expected)}\nReceived message: ${fmt(message)}`; }
            else if (expected instanceof RegExp) { pass = expected.test(message); what = `\n\nExpected pattern: ${expected}\nReceived message: ${fmt(message)}`; }
            else if (typeof expected === 'function') { pass = error instanceof expected; what = `\n\nExpected constructor: ${expected.name}\nReceived constructor: ${error && error.constructor && error.constructor.name}`; }
            else if (expected && typeof expected === 'object') { pass = equals(message, expected.message); what = `\n\nExpected message: ${fmt(expected.message)}\nReceived message: ${fmt(message)}`; }
        }
        check(name, pass, () => `${head(name)}${thrown ? what || `\n\nThrown: ${fmt(error)}` : '\n\nReceived function did not throw'}`);
    };
    def('toThrow', throwsImpl('toThrow'));
    def('toThrowError', throwsImpl('toThrowError'));
    const mockOf = (name) => {
        if (!actual || !actual.mock) fail(name, `${head(name)}\n\nMatcher error: received value must be a mock or spy function\nReceived: ${fmt(actual)}`);
        return actual.mock;
    };
    def('toHaveBeenCalled', () => { const m = mockOf('toHaveBeenCalled'); check('toHaveBeenCalled', m.calls.length > 0, () => `${head('toHaveBeenCalled', '')}\n\nExpected number of calls: ${negated ? '0' : '>= 1'}\nReceived number of calls: ${m.calls.length}`); });
    self.toBeCalled = self.toHaveBeenCalled;
    def('toHaveBeenCalledTimes', (n) => { const m = mockOf('toHaveBeenCalledTimes'); check('toHaveBeenCalledTimes', m.calls.length === n, () => `${head('toHaveBeenCalledTimes')}\n\nExpected number of calls: ${n}\nReceived number of calls: ${m.calls.length}`); });
    self.toBeCalledTimes = self.toHaveBeenCalledTimes;
    def('toHaveBeenCalledWith', (...args) => { const m = mockOf('toHaveBeenCalledWith'); check('toHaveBeenCalledWith', m.calls.some((c) => equals(c, args)), () => `${head('toHaveBeenCalledWith', '...expected')}\n\nExpected: ${fmt(args)}\nReceived: ${m.calls.map(fmt).join(', ') || 'no calls'}`); });
    self.toBeCalledWith = self.toHaveBeenCalledWith;
    def('toHaveBeenLastCalledWith', (...args) => { const m = mockOf('toHaveBeenLastCalledWith'); check('toHaveBeenLastCalledWith', m.calls.length > 0 && equals(m.calls[m.calls.length - 1], args), () => `${head('toHaveBeenLastCalledWith', '...expected')}\n\nExpected: ${fmt(args)}\nReceived: ${fmt(m.calls[m.calls.length - 1])}`); });
    self.lastCalledWith = self.toHaveBeenLastCalledWith;
    def('toHaveBeenNthCalledWith', (n, ...args) => { const m = mockOf('toHaveBeenNthCalledWith'); check('toHaveBeenNthCalledWith', m.calls.length >= n && equals(m.calls[n - 1], args), () => `${head('toHaveBeenNthCalledWith', 'n, ...expected')}\n\nExpected: ${fmt(args)}\nReceived: ${fmt(m.calls[n - 1])}`); });
    def('toHaveReturned', () => { const m = mockOf('toHaveReturned'); check('toHaveReturned', m.results.some((r) => r.type === 'return'), () => `${head('toHaveReturned', '')}`); });
    def('toHaveReturnedTimes', (n) => { const m = mockOf('toHaveReturnedTimes'); check('toHaveReturnedTimes', m.results.filter((r) => r.type === 'return').length === n, () => `${head('toHaveReturnedTimes')}`); });
    def('toHaveReturnedWith', (v) => { const m = mockOf('toHaveReturnedWith'); check('toHaveReturnedWith', m.results.some((r) => r.type === 'return' && equals(r.value, v)), () => `${head('toHaveReturnedWith')}\n\nExpected: ${fmt(v)}`); });
    def('toHaveLastReturnedWith', (v) => { const m = mockOf('toHaveLastReturnedWith'); const r = m.results[m.results.length - 1]; check('toHaveLastReturnedWith', !!r && r.type === 'return' && equals(r.value, v), () => `${head('toHaveLastReturnedWith')}\n\nExpected: ${fmt(v)}`); });
    for (const name of ['toMatchSnapshot', 'toMatchInlineSnapshot', 'toThrowErrorMatchingSnapshot', 'toThrowErrorMatchingInlineSnapshot']) {
        def(name, () => { throw require('internal/errors').notImplemented(`expect().${name}`); });
    }
    for (const [name, matcher] of Object.entries(customMatchers)) {
        def(name, (...args) => {
            const r = matcher.call({ isNot: negated, equals, utils: { printReceived: fmt, printExpected: fmt } }, actual, ...args);
            const finish = (res) => {
                if (!!res.pass === negated) fail(name, typeof res.message === 'function' ? res.message() : res.message || `expect(received).${name}`);
            };
            if (r && typeof r.then === 'function') return r.then(finish);
            finish(r);
        });
    }
    if (!negated) Object.defineProperty(self, 'not', { get: () => makeMatchers(actual, true, promiseMode, customMessage) });
    if (!promiseMode) {
        Object.defineProperty(self, 'resolves', { get: () => makeMatchers(actual, negated, 'resolves', customMessage) });
        Object.defineProperty(self, 'rejects', { get: () => makeMatchers(actual, negated, 'rejects', customMessage) });
    }
    return self;
}

const expect = makeExpect();

// ---- mock and spyOn ----
const allMocks = new Set();
function mock(impl) {
    let implementation = impl;
    const once = [];
    const mockState = { calls: [], results: [], instances: [], contexts: [], lastCall: undefined, invocationCallOrder: [] };
    const fn = function (...args) {
        mockState.calls.push(args);
        mockState.lastCall = args;
        mockState.contexts.push(this);
        mockState.instances.push(new.target ? this : undefined);
        const f = once.length ? once.shift() : implementation;
        try {
            const value = f ? (new.target ? Reflect.construct(f, args, new.target) : f.apply(this, args)) : undefined;
            mockState.results.push({ type: 'return', value });
            return value;
        } catch (e) {
            mockState.results.push({ type: 'throw', value: e });
            throw e;
        }
    };
    fn.mock = mockState;
    fn._isMockFunction = true;
    fn.getMockName = () => fn._mockName || 'mock';
    fn.mockName = (n) => { fn._mockName = n; return fn; };
    fn.mockImplementation = (f) => { implementation = f; return fn; };
    fn.mockImplementationOnce = (f) => { once.push(f); return fn; };
    fn.mockReturnValue = (v) => fn.mockImplementation(() => v);
    fn.mockReturnValueOnce = (v) => fn.mockImplementationOnce(() => v);
    fn.mockResolvedValue = (v) => fn.mockImplementation(() => Promise.resolve(v));
    fn.mockResolvedValueOnce = (v) => fn.mockImplementationOnce(() => Promise.resolve(v));
    fn.mockRejectedValue = (v) => fn.mockImplementation(() => Promise.reject(v));
    fn.mockRejectedValueOnce = (v) => fn.mockImplementationOnce(() => Promise.reject(v));
    fn.mockReturnThis = () => fn.mockImplementation(function () { return this; });
    fn.getMockImplementation = () => implementation;
    fn.mockClear = () => {
        mockState.calls = []; mockState.results = []; mockState.instances = []; mockState.contexts = []; mockState.lastCall = undefined;
        return fn;
    };
    fn.mockReset = () => { fn.mockClear(); implementation = undefined; once.length = 0; return fn; };
    fn.mockRestore = () => { fn.mockReset(); if (fn._restore) fn._restore(); };
    fn.withImplementation = (f, cb) => {
        const prev = implementation;
        implementation = f;
        const r = cb();
        if (r && typeof r.then === 'function') return r.finally(() => { implementation = prev; });
        implementation = prev;
        return r;
    };
    allMocks.add(fn);
    return fn;
}
mock.module = () => { throw require('internal/errors').notImplemented('mock.module'); };
mock.restore = () => { for (const m of allMocks) if (m._restore) m.mockRestore(); };
mock.clearAllMocks = () => { for (const m of allMocks) m.mockClear(); };

function spyOn(object, method) {
    const original = object[method];
    if (typeof original !== 'function') throw new TypeError(`spyOn: ${String(method)} is not a function`);
    const spy = mock(function (...args) { return original.apply(this, args); });
    spy._restore = () => { object[method] = original; };
    object[method] = spy;
    return spy;
}

let fakeNow = null;
function setSystemTime(time) {
    fakeNow = time === undefined ? null : time instanceof Date ? time.getTime() : Number(time);
    if (fakeNow === null) { if (Date._real) { globalThis.Date = Date._real; } return; }
    const Real = Date._real || Date;
    const Fake = function (...args) {
        if (!new.target) return new Real(fakeNow).toString();
        return args.length ? new Real(...args) : new Real(fakeNow);
    };
    Fake.prototype = Real.prototype;
    Fake.now = () => fakeNow;
    Fake.parse = Real.parse;
    Fake.UTC = Real.UTC;
    Fake._real = Real;
    globalThis.Date = Fake;
}

const jest = {
    fn: mock, spyOn, mock: () => { throw require('internal/errors').notImplemented('jest.mock'); },
    restoreAllMocks: mock.restore, clearAllMocks: mock.clearAllMocks, resetAllMocks: () => { for (const m of allMocks) m.mockReset(); },
    setSystemTime, now: () => (fakeNow === null ? Date.now() : fakeNow),
    useFakeTimers: () => { throw require('internal/errors').notImplemented('jest.useFakeTimers'); },
    useRealTimers: () => jest,
    setTimeout: (ms) => { state.defaultTimeout = ms; },
};

module.exports = {
    test, it: test, describe, expect, beforeAll, afterAll, beforeEach, afterEach, onTestFinished, mock, spyOn, jest, vi: jest,
    setSystemTime, setDefaultTimeout: (ms) => { state.defaultTimeout = ms; }, expectTypeOf: () => new Proxy({}, { get: () => () => {} }),
    xit: test.skip, xtest: test.skip, xdescribe: describe.skip, fit: test.only, fdescribe: describe.only,
    _state: state, _resetFile: resetFile, ExpectError,
};
