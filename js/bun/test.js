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

/// Values in messages as Bun's formatter shows them.
const fmt = (v) => require('internal/bun_inspect').inspect(v);

/// A value as Bun serializes it for toEqual's diff: keys in double quotes, one entry to a line, trailing commas.
function serialize(v, indent = '', seen = []) {
    if (v === null || typeof v !== 'object') return fmt(v);
    if (seen.includes(v)) return '[Circular]';
    if (v instanceof Date || v instanceof RegExp) return fmt(v);
    const inner = indent + '  ';
    const next = seen.concat([v]);
    if (Array.isArray(v)) {
        if (v.length === 0) return '[]';
        return '[\n' + v.map((x) => inner + serialize(x, inner, next) + ',').join('\n') + '\n' + indent + ']';
    }
    const name = Object.getPrototypeOf(v) && Object.getPrototypeOf(v) !== Object.prototype && v.constructor && v.constructor.name ? v.constructor.name + ' ' : '';
    const keys = Object.keys(v);
    if (keys.length === 0) return name + '{}';
    return name + '{\n' + keys.map((k) => `${inner}${JSON.stringify(k)}: ${serialize(v[k], inner, next)},`).join('\n') + '\n' + indent + '}';
}

/// A unified diff of the two serializations, one line of context around each change, as bun test prints it.
function lineDiff(expected, received) {
    const a = serialize(expected).split('\n'), b = serialize(received).split('\n');
    // Longest common subsequence, then the edit script.
    const n = a.length, m = b.length;
    const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const ops = [];  // [kind, text, aLine, bLine]
    let i = 0, j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) { ops.push([' ', a[i], i, j]); i++; j++; }
        else if (j < m && (i === n || lcs[i][j + 1] > lcs[i + 1][j])) { ops.push(['+', b[j], i, j]); j++; }
        else { ops.push(['-', a[i], i, j]); i++; }
    }
    const out = [];
    let removed = 0, added = 0;
    for (let k = 0; k < ops.length;) {
        if (ops[k][0] === ' ') { k++; continue; }
        let start = Math.max(0, k - 1);
        let end = k;
        while (end < ops.length) {
            if (ops[end][0] !== ' ') { end++; continue; }
            // Close the hunk unless another change comes within the context.
            let next = end;
            while (next < ops.length && ops[next][0] === ' ') next++;
            if (next < ops.length && next - end <= 2) { end = next; continue; }
            end = Math.min(end + 1, ops.length);
            break;
        }
        const hunk = ops.slice(start, end);
        const aCount = hunk.filter((o) => o[0] !== '+').length, bCount = hunk.filter((o) => o[0] !== '-').length;
        // No header when the one hunk is the whole of both texts.
        if (!(start === 0 && end === ops.length && out.length === 0)) out.push(`@@ -${hunk[0][2] + 1},${aCount} +${hunk[0][3] + 1},${bCount} @@`);
        for (const [kind, text] of hunk) {
            if (kind === '-') removed++;
            if (kind === '+') added++;
            out.push(`${kind === ' ' ? ' ' : kind} ${text}`);
        }
        k = end;
    }
    return `${out.join('\n')}\n\n- Expected  - ${removed}\n+ Received  + ${added}`;
}
/// A value as a snapshot holds it (Bun's form of Jest's pretty-format): quoted keys, trailing commas; an object or
/// an array starts and ends on a line of its own.
function snapshotValue(v, indent, seen) {
    if (typeof v === 'string') return JSON.stringify(v).replace(/\\n/g, '\n');
    if (typeof v === 'bigint') return `${v}n`;
    if (typeof v === 'symbol') return v.toString();
    if (typeof v === 'function') return v.name ? `[Function ${v.name}]` : '[Function]';
    if (v === null || typeof v !== 'object') return Object.is(v, -0) ? '-0' : String(v);
    if (seen.includes(v)) return '[Circular]';
    if (v instanceof Date) return v.toISOString();
    if (v instanceof RegExp) return String(v);
    if (v instanceof Error) return `[${v.name}: ${v.message}]`;
    const inner = indent + '  ';
    const next = seen.concat([v]);
    if (Array.isArray(v)) {
        if (!v.length) return '[]';
        return '[\n' + v.map((x) => `${inner}${snapshotValue(x, inner, next)},`).join('\n') + '\n' + indent + ']';
    }
    if (v instanceof Map) {
        if (!v.size) return 'Map {}';
        return 'Map {\n' + [...v].map(([k, x]) => `${inner}${snapshotValue(k, inner, next)} => ${snapshotValue(x, inner, next)},`).join('\n') + '\n' + indent + '}';
    }
    if (v instanceof Set) {
        if (!v.size) return 'Set {}';
        return 'Set {\n' + [...v].map((x) => `${inner}${snapshotValue(x, inner, next)},`).join('\n') + '\n' + indent + '}';
    }
    const proto = Object.getPrototypeOf(v);
    const name = proto === null ? 'Object ' : proto !== Object.prototype && v.constructor && v.constructor.name ? v.constructor.name + ' ' : '';
    const keys = Object.keys(v);
    if (!keys.length) return `${name}{}`;
    return `${name}{\n` + keys.map((k) => `${inner}${JSON.stringify(k)}: ${snapshotValue(v[k], inner, next)},`).join('\n') + '\n' + indent + '}';
}
function snapshotText(v) {
    const t = snapshotValue(v, '', []);
    return v !== null && typeof v === 'object' && !(v instanceof Date) && !(v instanceof RegExp) ? `\n${t}\n` : t;
}

/// A template's text as an inline snapshot holds it: without the first and last line when they are blank, and without
/// the indentation all its lines share.
function dedent(t) {
    let lines = t.split('\n');
    if (lines.length > 1 && lines[0].trim() === '') lines = lines.slice(1);
    if (lines.length > 1 && lines[lines.length - 1].trim() === '') lines = lines.slice(0, -1);
    let common = Infinity;
    for (const l of lines) if (l.trim() !== '') common = Math.min(common, l.length - l.trimStart().length);
    if (common === Infinity) common = 0;
    return lines.map((l) => l.slice(common)).join('\n');
}
/// The test file's frame of a stack: { file, line, column } of the call (the column is the matcher's name).
function callSite(stack) {
    for (const l of String(stack).split('\n').slice(1)) {
        if (l.includes('pechka:')) continue;
        const m = /\(?([^()\s]+):(\d+):(\d+)\)?\s*$/.exec(l);
        if (m) return { file: m[1], line: Number(m[2]), column: Number(m[3]) };
    }
    return null;
}

/// toEqual's message: values side by side when both are plain, a diff when either has structure.
function equalMessage(head, expected, actual, negated) {
    if (negated) return `${head}\n\nExpected: not ${fmt(expected)}`;
    if ((expected === null || typeof expected !== 'object') && (actual === null || typeof actual !== 'object')) {
        return `${head}\n\nExpected: ${fmt(expected)}\nReceived: ${fmt(actual)}`;
    }
    return `${head}\n\n${lineDiff(expected, actual)}`;
}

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
    def('toBe', (expected) => check('toBe', Object.is(actual, expected), () => negated
        ? `${head('toBe')}\n\nExpected: not ${fmt(expected)}`
        : `${head('toBe')}\n\nExpected: ${fmt(expected)}\nReceived: ${fmt(actual) === fmt(expected) && typeof actual === 'object' ? 'serializes to the same string' : fmt(actual)}`));
    def('toEqual', (expected) => check('toEqual', equals(actual, expected, false), () => equalMessage(head('toEqual'), expected, actual, negated)));
    def('toStrictEqual', (expected) => check('toStrictEqual', equals(actual, expected, true), () => equalMessage(head('toStrictEqual'), expected, actual, negated)));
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
        `${head('toMatch')}\n\nExpected substring or pattern: ${negated ? 'not ' : ''}${re instanceof RegExp ? re : fmt(re)}\nReceived: ${fmt(actual)}`));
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
        check(name, pass, () => `${head(name, expected === undefined ? '' : 'expected')}${thrown ? what || `\n\nThrown: ${fmt(error)}` : '\n\nReceived function did not throw\nReceived value: undefined'}`);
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
    // Snapshots: the runner gives each file a store (`state.snapshots`), read from and written to
    // __snapshots__/<file>.snap in Bun's format.
    const snapshot = (name, value, hint) => {
        const store = state.snapshots;
        if (!store || !state.testName) throw new Error(`${name}() can only be used in a test`);
        const base = hint === undefined ? state.testName : `${state.testName}: ${hint}`;
        const count = (store.counts.get(base) || 0) + 1;
        store.counts.set(base, count);
        const key = `${base} ${count}`;
        const text = snapshotText(value);
        const have = store.entries.get(key);
        if (have === undefined || store.update) {
            if (have !== text) { store.entries.set(key, text); store.changed = true; }
            if (have === undefined) store.added++; else if (have !== text) store.updated++; else store.passed++;
            return;
        }
        if (have === text) { store.passed++; return; }
        store.failed++;
        try {
            fail(name, `${head(name)}\n\nExpected: ${have.trim()}\nReceived: ${text.trim()}`);
        } catch (e) {
            e.withPlace = true;  // bun test shows where a snapshot failed
            throw e;
        }
    };
    def('toMatchSnapshot', (a, b) => snapshot('toMatchSnapshot', actual, typeof a === 'string' ? a : b));
    def('toThrowErrorMatchingSnapshot', (hint) => {
        let message;
        try { actual(); } catch (e) { message = e && e.message !== undefined ? e.message : String(e); }
        if (message === undefined) fail('toThrowErrorMatchingSnapshot', `${head('toThrowErrorMatchingSnapshot', '')}\n\nReceived function did not throw`);
        snapshot('toThrowErrorMatchingSnapshot', message, hint);
    });
    // Inline snapshots: the text is the argument itself. A missing one (or any, with -u) is written into the test file
    // when the file is done (the runner's `writeInline`), at the call the stack names.
    const inline = (name, value, given) => {
        const store = state.snapshots;
        if (!store || !state.testName) throw new Error(`${name}() can only be used in a test`);
        const text = snapshotText(value).replace(/^\n/, '').replace(/\n$/, '');
        if (given !== undefined && typeof given !== 'string') throw new TypeError(`${name}() expects a string`);
        const have = given === undefined ? undefined : dedent(given);
        if (have === text && !store.update) { store.passed++; return; }
        if (have === undefined || store.update) {
            const site = callSite(new Error().stack);
            if (!site) throw new Error(`${name}(): could not find the call in the test file`);
            store.inline.push(Object.assign(site, { name, text }));
            if (have === undefined) store.added++; else store.updated++;
            return;
        }
        store.failed++;
        try {
            fail(name, `${head(name)}\n\nExpected: ${have}\nReceived: ${text}`);
        } catch (e) {
            e.withPlace = true;
            throw e;
        }
    };
    def('toMatchInlineSnapshot', (given) => inline('toMatchInlineSnapshot', actual, given));
    def('toThrowErrorMatchingInlineSnapshot', (given) => {
        let message;
        try { actual(); } catch (e) { message = e && e.message !== undefined ? e.message : String(e); }
        if (message === undefined) fail('toThrowErrorMatchingInlineSnapshot', `${head('toThrowErrorMatchingInlineSnapshot', '')}\n\nReceived function did not throw`);
        inline('toThrowErrorMatchingInlineSnapshot', message, given);
    });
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
/// mock.module(specifier, factory): later imports and requires of the module get what the factory returns; one loaded
/// already changes in place. The specifier resolves from the test file running.
mock.module = (specifier, factory) => {
    const from = state.currentFile || require('node/path').join(process.cwd(), '[test]');
    require('internal/loader').mockModule(specifier, factory, from);
};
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
    xit: test.skip, xtest: test.skip, xdescribe: describe.skip,
};
// Jest's two more names, and what the runner and node:test use: not names of Bun's, so not listed.
for (const [name, value] of Object.entries({ fit: test.only, fdescribe: describe.only, _state: state, _resetFile: resetFile, ExpectError })) {
    Object.defineProperty(module.exports, name, { value });
}
