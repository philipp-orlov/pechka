// node:assert, the legacy (loose) form; node/assert_strict.js is the strict one.
'use strict';

const { inspect } = require('internal/inspect');
const { deepEqual: deep } = require('internal/deep_equal');

class AssertionError extends Error {
    constructor(options = {}) {
        const { message, actual, expected, operator, stackStartFn } = options;
        super(message !== undefined ? String(message) : `${inspect(actual)} ${operator} ${inspect(expected)}`);
        this.name = 'AssertionError';
        this.code = 'ERR_ASSERTION';
        this.actual = actual;
        this.expected = expected;
        this.operator = operator;
        this.generatedMessage = message === undefined;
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

function describeDiff(operator, actual, expected) {
    const a = inspect(actual, { depth: 4 }), e = inspect(expected, { depth: 4 });
    const what = {
        deepStrictEqual: 'Expected values to be strictly deep-equal:',
        strictEqual: 'Expected values to be strictly equal:',
        deepEqual: 'Expected values to be loosely deep-equal:',
        equal: 'Expected values to be loosely equal:',
        notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
        notStrictEqual: 'Expected "actual" to be strictly unequal to:',
    }[operator] || `Expected values to satisfy ${operator}:`;
    if (operator.startsWith('not')) return `${what}\n\n${a}`;
    return `${what}\n+ actual - expected\n\n+ ${a.split('\n').join('\n+ ')}\n- ${e.split('\n').join('\n- ')}`;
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
        if (!(a == b || (Number.isNaN(a) && Number.isNaN(b)))) fail(a, b, message !== undefined ? message : describeDiff('equal', a, b), '==', equal);
    };
    const notEqualFn = function notEqual(a, b, message) {
        if (a == b || (Number.isNaN(a) && Number.isNaN(b))) fail(a, b, message !== undefined ? message : `${inspect(a)} != ${inspect(b)}`, '!=', notEqual);
    };
    assert.strictEqual = function strictEqual(a, b, message) {
        if (!Object.is(a, b)) fail(a, b, message !== undefined ? message : describeDiff('strictEqual', a, b), 'strictEqual', strictEqual);
    };
    assert.notStrictEqual = function notStrictEqual(a, b, message) {
        if (Object.is(a, b)) fail(a, b, message !== undefined ? message : describeDiff('notStrictEqual', a, b), 'notStrictEqual', notStrictEqual);
    };
    assert.deepStrictEqual = function deepStrictEqual(a, b, message) {
        if (!deep(a, b, true)) fail(a, b, message !== undefined ? message : describeDiff('deepStrictEqual', a, b), 'deepStrictEqual', deepStrictEqual);
    };
    assert.notDeepStrictEqual = function notDeepStrictEqual(a, b, message) {
        if (deep(a, b, true)) fail(a, b, message !== undefined ? message : describeDiff('notDeepStrictEqual', a, b), 'notDeepStrictEqual', notDeepStrictEqual);
    };
    const deepEqualFn = function deepEqual(a, b, message) {
        if (!deep(a, b, false)) fail(a, b, message !== undefined ? message : describeDiff('deepEqual', a, b), 'deepEqual', deepEqual);
    };
    const notDeepEqualFn = function notDeepEqual(a, b, message) {
        if (deep(a, b, false)) fail(a, b, message !== undefined ? message : 'Expected "actual" not to be loosely deep-equal to:\n\n' + inspect(b), 'notDeepEqual', notDeepEqual);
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
        const sub = (x, y) => {
            if (y === null || typeof y !== 'object') return Object.is(x, y);
            if (x === null || typeof x !== 'object') return false;
            return Object.keys(y).every((k) => sub(x[k], y[k]));
        };
        if (!sub(a, b)) fail(a, b, message, 'partialDeepStrictEqual', partialDeepStrictEqual);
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
