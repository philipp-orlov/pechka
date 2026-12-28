// node:assert, the legacy (loose) form; node/assert_strict.js is the strict one.
'use strict';

const { inspect } = require('internal/inspect');
const { deepEqual: deep } = require('internal/deep_equal');

const readable = {
    deepStrictEqual: 'Expected values to be strictly deep-equal:',
    partialDeepStrictEqual: 'Expected values to be partially and strictly deep-equal:',
    strictEqual: 'Expected values to be strictly equal:',
    strictEqualObject: 'Expected "actual" to be reference-equal to "expected":',
    deepEqual: 'Expected values to be loosely deep-equal:',
    notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
    notStrictEqual: 'Expected "actual" to be strictly unequal to:',
    notStrictEqualObject: 'Expected "actual" not to be reference-equal to "expected":',
    notDeepEqual: 'Expected "actual" not to be loosely deep-equal to:',
};
const show = (v) => inspect(v, { compact: false, customInspect: false, depth: 1000, maxArrayLength: Infinity, showHidden: false, showProxy: false, sorted: true, getters: true, breakLength: 80 });
const isObject = (v) => typeof v === 'object' && v !== null;

/// The error without its stack, as a message shows it that has no words of the program.
const bare = (e) => Object.defineProperties(Object.assign(Object.create(Object.getPrototypeOf(e)), e), Object.fromEntries(['message', 'cause', 'errors'].filter((k) => Object.hasOwn(e, k))
    .map((k) => [k, { value: e[k], configurable: true, writable: true }])));

/// The shortest way from the lines `b` to the lines `a` (Myers), from its end: [1, a line only `a` has], [-1, one only `b` has], [0, a line of both].
/// Null: they differ in too many lines (as in Bun, the steps would take more than 64 MB).
function lineDiff(a, b, commas) {
    const same = (x, y) => x === y || (commas && (`${x},` === y || x === `${y},`));
    const max = a.length + b.length, v = new Int32Array(2 * max + 3), trace = [], at = max + 1, out = [];
    const down = (d, k) => k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]);
    for (let d = 0, done = false; !done; d++) {
        if ((d + 1) * (2 * max + 1) > 1 << 24) return null;
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
            let x = down(d, k) ? v[at + k + 1] : v[at + k - 1] + 1, y = x - k;
            while (x < a.length && y < b.length && same(a[x], b[y])) x++, y++;
            v[at + k] = x;
            if (x >= a.length && y >= b.length) { done = true; break; }
        }
    }
    let x = a.length, y = b.length;
    for (let d = trace.length - 1; d >= 0; d--) {
        v.set(trace[d]);
        const k = x - y, from = down(d, k) ? k + 1 : k - 1, px = v[at + from], py = px - from;
        for (; x > px && y > py && x > 0 && y > 0; x--, y--) out.push([0, commas && !a[x - 1].endsWith(',') ? b[y - 1] : a[x - 1]]);
        if (d > 0) out.push(x > px ? [1, a[--x]] : [-1, b[--y]]);
    }
    return out;
}
/// The lines of the difference; of more than seven that are the same in a row the first five and the last.
function showDiff(diff) {
    let text = '', alike = 0, skipped = false;
    for (let i = diff.length - 1; i >= 0; i--) {
        const [kind, line] = diff[i];
        if (kind && alike) {
            if (alike > 7) { text += '...\n'; skipped = true; }
            if (alike === 7) text += `  ${diff[i + 2][1]}\n`;
            if (alike > 5) text += `  ${diff[i + 1][1]}\n`;
            alike = 0;
        }
        if (kind) text += `${kind > 0 ? '+' : '-'} ${line}\n`;
        else if (alike++ < 5) text += `  ${line}\n`;
    }
    return { text: `\n${text.trimEnd()}`, skipped };
}
/// The message of `strictEqual`, `deepStrictEqual` and `partialDeepStrictEqual`, whose first line may be the program's: Node's words.
function describe(operator, actual, expected, message) {
    const a = show(actual), e = show(expected), as = a.split('\n'), es = e.split('\n');
    let title = readable[operator === 'strictEqual' && ((isObject(actual) && isObject(expected)) || (typeof actual === 'function' && typeof expected === 'function')) ? 'strictEqualObject' : operator];
    let head = '+ actual - expected', skipped = false, text;
    if (as.length === 1 && es.length === 1 && (!isObject(actual) || !isObject(expected))) {
        const quotes = (typeof actual === 'string' ? 2 : 0) + (typeof expected === 'string' ? 2 : 0);
        if (a.length + e.length - quotes <= 12 && (actual !== 0 || expected !== 0)) {
            head = '';
            text = `${a} !== ${e}`;
        } else {
            text = `\n+ ${a}\n- ${e}`;
            if (a.length + e.length <= 80) {
                let i = 0;
                while (i < a.length && a[i] === e[i]) i++;
                if (i > 2 && a !== e) text += `\n${' '.repeat(i + 2)}^`;
            }
        }
    } else if (a === e) {
        title = 'Values have same structure but are not reference-equal:';
        head = '';
        skipped = as.length > 50;
        text = skipped ? `${as.slice(0, 50).join('\n')}\n...}` : a;
    } else {
        const diff = lineDiff(as, es, isObject(actual));
        if (diff !== null) ({ text, skipped } = showDiff(diff));
        else {
            head = '';
            skipped = true;
            text = `${as.slice(0, 50).join('\n')}\n...`;
        }
    }
    return `${message || title}\n${head}${skipped ? '\n... Skipped lines' : ''}\n${text}\n`;
}
function describeOther(operator, actual, expected) {
    let a = show(actual);
    if (operator === 'notDeepStrictEqual' || operator === 'notStrictEqual') {
        const title = readable[operator === 'notStrictEqual' && (isObject(actual) || typeof actual === 'function') ? 'notStrictEqualObject' : operator];
        const lines = a.split('\n');
        if (lines.length === 1) return `${title}${a.length > 5 ? '\n\n' : ' '}${a}`;
        return `${title}\n\n${lines.length > 50 ? `${lines.slice(0, 46).join('\n')}\n...` : a}\n`;
    }
    let e = show(expected);
    if (operator === 'notDeepEqual' && a === e) {
        const text = `${readable.notDeepEqual}\n\n${a}`;
        return text.length > 1024 ? `${text.slice(0, 1021)}...` : text;
    }
    if (a.length > 512) a = `${a.slice(0, 509)}...`;
    if (e.length > 512) e = `${e.slice(0, 509)}...`;
    if (operator === 'deepEqual') return `${readable.deepEqual}\n\n${a}\n\nshould loosely deep-equal\n\n${e}`;
    if (operator === 'notDeepEqual') return `Expected values not to be loosely deep-equal:\n\n${a}\n\nshould not loosely deep-equal\n\n${e}`;
    return `${a} ${operator} ${e}`;
}

class AssertionError extends Error {
    constructor(options = {}) {
        const { message, actual, expected, operator, stackStartFn } = options;
        const [a, e] = !message && actual instanceof Error && expected instanceof Error ? [bare(actual), bare(expected)] : [actual, expected];
        super(operator === 'strictEqual' || operator === 'deepStrictEqual' || operator === 'partialDeepStrictEqual' ? describe(operator, a, e, message)
            : message != null ? String(message) : describeOther(operator, a, e));
        this.name = 'AssertionError';
        this.code = 'ERR_ASSERTION';
        this.actual = actual;
        this.expected = expected;
        this.operator = operator;
        this.generatedMessage = !message;
        if (Error.captureStackTrace) Error.captureStackTrace(this, stackStartFn || AssertionError);
    }
}

AssertionError.prototype.toString = function toString() { return `${this.name} [${this.code}]: ${this.message}`; };

/// assert.CallTracker: counts the calls of the functions it wraps, and says which were not called as often as stated.
class CallTracker {
    #tracked = [];
    constructor() { process.emitWarning('assert.CallTracker is deprecated.', 'DeprecationWarning', 'DEP0173'); }
    calls(fn, exact) {
        if (typeof fn === 'number') { exact = fn; fn = undefined; }
        if (fn === undefined) fn = () => {};
        if (exact === undefined) exact = 1;
        const record = { fn, exact, calls: [], name: fn.name || 'calls', stack: new Error() };
        const tracked = function (...args) {
            record.calls.push({ thisArg: this, arguments: args });
            return fn.apply(this, args);
        };
        record.tracked = tracked;
        this.#tracked.push(record);
        return tracked;
    }
    #find(fn) {
        const record = this.#tracked.find((r) => r.tracked === fn);
        if (!record) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('fn', fn, 'is not a tracked function');
        return record;
    }
    getCalls(fn) { return this.#find(fn).calls.slice(); }
    reset(fn) { for (const r of fn === undefined ? this.#tracked : [this.#find(fn)]) r.calls = []; }
    report() {
        return this.#tracked.filter((r) => r.calls.length !== r.exact).map((r) => ({
            message: `Expected the ${r.name} function to be executed ${r.exact} time(s) but was executed ${r.calls.length} time(s).`,
            actual: r.calls.length, expected: r.exact, operator: r.name, stack: r.stack,
        }));
    }
    verify() {
        const errors = this.report();
        if (errors.length === 0) return;
        throw new AssertionError(errors.length === 1 ? errors[0] : { message: 'Functions were not called the expected number of times', details: errors });
    }
}

function fail(actual, expected, message, operator, fn) {
    if (message instanceof Error) throw message;
    throw new AssertionError({ message, actual, expected, operator, stackStartFn: fn });
}

/// Whether `x` has all that `y` has: the names of an object, the entries of a map or a set, the elements of an array in their order.
function holds(x, y, open) {
    if (Object.is(x, y)) return true;
    if (!isObject(x) || !isObject(y)) return false;
    const tag = Object.prototype.toString.call(y);
    if (Object.prototype.toString.call(x) !== tag) return false;
    const outer = open.get(y);
    if (outer === x) return true;  // (they are being compared further out)
    open.set(y, x);
    const result = holdsAll(x, y, tag, open);
    open.set(y, outer);
    return result;
}
function holdsAll(x, y, tag, open) {
    if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') { x = new Uint8Array(x); y = new Uint8Array(y); }
    if (y instanceof Date || y instanceof RegExp || y instanceof String || y instanceof Number || y instanceof Boolean)
        return deep(x, y, true);
    if (y instanceof Error && (x.name !== y.name || x.message !== y.message || (Object.hasOwn(y, 'cause') && !(Object.hasOwn(x, 'cause') && holds(x.cause, y.cause, open))))) return false;
    if (Array.isArray(y) || (ArrayBuffer.isView(y) && tag !== '[object DataView]')) {
        let at = 0;
        for (let i = 0; i < y.length; i++, at++) {
            while (at < x.length && !holds(x[at], y[i], open)) at++;
            if (at >= x.length) return false;
        }
        return true;
    }
    if (y instanceof Map || y instanceof Set) {
        const map = y instanceof Map, taken = new Set();
        for (const [k, v] of y.entries()) {
            if (x.has(k)) {
                if (map && !holds(x.get(k), v, open)) return false;
                continue;
            }
            const like = isObject(k) && [...x.keys()].find((q) => isObject(q) && !taken.has(q) && holds(q, k, open) && (!map || holds(x.get(q), v, open)));
            if (!like) return false;
            taken.add(like);
        }
    }
    return Reflect.ownKeys(y).every((k) => !Object.prototype.propertyIsEnumerable.call(y, k) || (Object.hasOwn(x, k) && holds(x[k], y[k], open)));
}

function makeAssert(strict) {
    function assert(value, message) { if (!value) innerOk(assert, value, message); }
    function innerOk(fn, value, message) {
        if (message instanceof Error) throw message;
        throw new AssertionError({
            message: message !== undefined ? message : value === undefined && arguments.length < 3 ? 'No value argument passed to `assert.ok()`' : 'The expression evaluated to a falsy value:\n\n  assert(' + inspect(value) + ')\n',
            actual: value, expected: true, operator: '==', stackStartFn: fn,
        });
    }
    assert.ok = function ok(value, message) { if (!value) innerOk(ok, value, message); };
    assert.fail = function failFn(message = 'Failed') {
        if (message instanceof Error) throw message;
        throw new AssertionError({ message, operator: 'fail', stackStartFn: failFn });
    };
    const equalFn = function equal(a, b, message) {
        if (!(a == b || (Number.isNaN(a) && Number.isNaN(b)))) fail(a, b, message, '==', equal);
    };
    const notEqualFn = function notEqual(a, b, message) {
        if (a == b || (Number.isNaN(a) && Number.isNaN(b))) fail(a, b, message, '!=', notEqual);
    };
    assert.strictEqual = function strictEqual(a, b, message) {
        if (!Object.is(a, b)) fail(a, b, message, 'strictEqual', strictEqual);
    };
    assert.notStrictEqual = function notStrictEqual(a, b, message) {
        if (Object.is(a, b)) fail(a, b, message, 'notStrictEqual', notStrictEqual);
    };
    assert.deepStrictEqual = function deepStrictEqual(a, b, message) {
        if (!deep(a, b, true)) fail(a, b, message, 'deepStrictEqual', deepStrictEqual);
    };
    assert.notDeepStrictEqual = function notDeepStrictEqual(a, b, message) {
        if (deep(a, b, true)) fail(a, b, message, 'notDeepStrictEqual', notDeepStrictEqual);
    };
    const deepEqualFn = function deepEqual(a, b, message) {
        if (!deep(a, b, false)) fail(a, b, message, 'deepEqual', deepEqual);
    };
    const notDeepEqualFn = function notDeepEqual(a, b, message) {
        if (deep(a, b, false)) fail(a, b, message, 'notDeepEqual', notDeepEqual);
    };
    assert.equal = strict ? assert.strictEqual : equalFn;
    assert.notEqual = strict ? assert.notStrictEqual : notEqualFn;
    assert.deepEqual = strict ? assert.deepStrictEqual : deepEqualFn;
    assert.notDeepEqual = strict ? assert.notDeepStrictEqual : notDeepEqualFn;

    function matches(err, expected, message, fn) {
        if (expected === undefined) return;
        if (typeof expected === 'function') {
            if (expected.prototype !== undefined && err instanceof expected) return;
            if (Error.isPrototypeOf(expected) || expected === Error) fail(err, expected, message || `The error is expected to be an instance of "${expected.name}". Received "${err && err.constructor && err.constructor.name}"`, 'throws', fn);
            if (expected.call({}, err) === true) return;
            fail(err, expected, message || 'The validation function is expected to return "true". Received false', 'throws', fn);
        }
        if (expected instanceof RegExp) {
            if (expected.test(String(err))) return;
            fail(err, expected, message || `The input did not match the regular expression ${expected}. Input:\n\n${inspect(String(err))}\n`, 'throws', fn);
        }
        if (typeof expected === 'object' && expected !== null) {
            for (const k of Object.keys(expected)) {
                const want = expected[k];
                const got = err == null ? undefined : err[k];
                const ok = want instanceof RegExp && typeof got === 'string' ? want.test(got) : deep(got, want, true);
                if (!ok) fail(err, expected, message || `Expected values to be strictly deep-equal:\n+ actual - expected\n\n  Comparison {\n+   ${k}: ${inspect(got)}\n-   ${k}: ${inspect(want)}\n  }`, 'throws', fn);
            }
        }
    }
    assert.throws = function throws(block, expected, message) {
        if (typeof expected === 'string') { message = expected; expected = undefined; }
        try { block(); } catch (e) { matches(e, expected, message, throws); return; }
        fail(undefined, expected, message ? `Missing expected exception: ${message}` : 'Missing expected exception.', 'throws', throws);
    };
    assert.doesNotThrow = function doesNotThrow(block, expected, message) {
        if (typeof expected === 'string') { message = expected; expected = undefined; }
        try { block(); } catch (e) { fail(e, expected, `Got unwanted exception${message ? ': ' + message : '.'}\nActual message: "${e && e.message}"`, 'doesNotThrow', doesNotThrow); }
    };
    assert.rejects = async function rejects(promiseOrFn, expected, message) {
        if (typeof expected === 'string') { message = expected; expected = undefined; }
        try { await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn); } catch (e) { matches(e, expected, message, rejects); return; }
        fail(undefined, expected, message ? `Missing expected rejection: ${message}` : 'Missing expected rejection.', 'rejects', rejects);
    };
    assert.doesNotReject = async function doesNotReject(promiseOrFn, expected, message) {
        try { await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn); } catch (e) { fail(e, expected, `Got unwanted rejection.\nActual message: "${e && e.message}"`, 'doesNotReject', doesNotReject); }
    };
    assert.match = function match(string, re, message) {
        if (typeof string !== 'string' || !re.test(string)) fail(string, re, message || `The input did not match the regular expression ${re}. Input:\n\n${inspect(string)}\n`, 'match', match);
    };
    assert.doesNotMatch = function doesNotMatch(string, re, message) {
        if (typeof string === 'string' && re.test(string)) fail(string, re, message || `The input was expected to not match the regular expression ${re}. Input:\n\n${inspect(string)}\n`, 'doesNotMatch', doesNotMatch);
    };
    assert.ifError = function ifError(err) {
        if (err !== null && err !== undefined) {
            if (err instanceof Error) throw err;
            throw new AssertionError({ message: `ifError got unwanted exception: ${inspect(err)}`, actual: err, expected: null, operator: 'ifError', stackStartFn: ifError });
        }
    };
    assert.partialDeepStrictEqual = function partialDeepStrictEqual(a, b, message) {
        if (!holds(a, b, new Map())) fail(a, b, message, 'partialDeepStrictEqual', partialDeepStrictEqual);
    };
    assert.AssertionError = AssertionError;
    assert.CallTracker = CallTracker;
    return assert;
}

const assert = makeAssert(false);
assert.strict = makeAssert(true);
assert.strict.strict = assert.strict;

/// assert.Assert: the assertions as methods of an object; { strict: true } makes them the strict ones.
function Assert(options) {
    if (!new.target) {
        const e = new TypeError('Class constructor Assert cannot be invoked without `new`');
        e.code = 'ERR_CONSTRUCT_CALL_REQUIRED';
        throw e;
    }
    Object.defineProperty(this, kStrict, { value: Boolean(options && options.strict) });
}
const kStrict = Symbol('strict');
for (const name of Object.keys(assert)) {
    if (name === 'CallTracker' || name === 'strict') continue;
    Assert.prototype[name] = typeof assert[name] !== 'function' || name === 'AssertionError' ? assert[name]
        : function (...args) { return (this[kStrict] ? assert.strict : assert)[name](...args); };
}
assert.Assert = assert.strict.Assert = Assert;
module.exports = assert;
