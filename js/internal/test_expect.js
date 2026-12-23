// expect() of bun:test and of vitest: the matchers, the asymmetric matchers, soft and polled assertions, and the equality
// they share. The two modules differ in a few places (`vitest` below), as Bun's documentation lists them.
'use strict';

const state = require('internal/test_state');
const { deepEqual } = require('internal/deep_equal');
const { fmt, kAsymmetric, isDomNode, serializers, printBun, prettyFormat, lineDiff, compared } = require('internal/test_print');
const { matchers: snapshotMatchers, callSite } = require('internal/test_snapshots');

class ExpectError extends Error {
    constructor(message, matcherName) {
        super(message);
        this.name = 'Error';
        Object.defineProperty(this, 'matcherResult', { value: { pass: false, message }, configurable: true, writable: true });
        Object.defineProperty(this, 'matcherName', { value: matcherName, configurable: true, writable: true });
    }
}

const isObject = (v) => v !== null && typeof v === 'object';
const isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
const kRealTimeout = setTimeout, kRealNow = () => native.now();

// ---- equality ----
const testers = [];
const isAsymmetric = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && !isDomNode(v) && typeof v.asymmetricMatch === 'function';

/// An asymmetric matcher met a promise that is pending: the matcher runs again when it settled.
class Waits { constructor(promise) { this.promise = promise; } }

const kStrict = { strict: true }, kLoose = { strict: false };
/// Equality with asymmetric matchers and the program's testers anywhere inside; `strict` checks types, holes and undefined
/// properties too. `subset`: an object of the expected value may have fewer keys (toMatchObject).
function equals(a, b, o = kLoose, sa = [], sb = []) {
    const custom = o.testers === undefined ? testers : o.testers;
    if (isAsymmetric(b)) return isAsymmetric(a) ? a === b || deepEqual(a, b, true) : !!b.asymmetricMatch(a, custom);
    if (isAsymmetric(a)) return !!a.asymmetricMatch(b, custom);
    for (const t of custom) {
        const r = t.call({ equals: outerEquals }, a, b, custom);
        if (r !== undefined) return !!r;
    }
    if (Object.is(a, b)) return true;
    if (!isObject(a) || !isObject(b)) return false;
    if (isDomNode(a) || isDomNode(b)) return isDomNode(a) && isDomNode(b) && a.isEqualNode(b);
    const tag = Object.prototype.toString.call(a);
    if (tag !== Object.prototype.toString.call(b) || Array.isArray(a) !== Array.isArray(b)) return false;
    if (tag === '[object KeyObject]' || tag === '[object CryptoKey]' || ArrayBuffer.isView(a) || a instanceof ArrayBuffer) return deepEqual(a, b, true);
    if (o.strict && !Array.isArray(a)) {
        const pa = Object.getPrototypeOf(a), pb = Object.getPrototypeOf(b);
        if (pa !== pb && (pa || Object.prototype) !== (pb || Object.prototype)) return false;
    }
    // A cycle: the two have to come back to the same place.
    for (let i = sa.length; i-- > 0;) {
        if (sa[i] === a) return sb[i] === b;
        if (sb[i] === b) return false;
    }
    sa = sa.concat([a]);
    sb = sb.concat([b]);
    const eq = (x, y) => equals(x, y, o, sa, sb);
    if (a instanceof Date) return Object.is(a.getTime(), b.getTime());
    if (a instanceof RegExp) return a.source === b.source && a.flags === b.flags;
    if (a instanceof Number || a instanceof String || a instanceof Boolean) { if (!Object.is(a.valueOf(), b.valueOf())) return false; }
    if (a instanceof URL) return a.href === b.href;
    if (a instanceof Error && (a.message !== b.message || a.name !== b.name || !eq(a.cause, b.cause) || !eq(a.errors, b.errors))) return false;
    if (a instanceof Map || a instanceof Set) {
        if (a.size !== b.size) return false;
        const rest = [...b];
        for (const x of a) {
            const same = a instanceof Map ? (y) => Object.is(x[0], y[0]) && eq(x[1], y[1]) : (y) => Object.is(x, y);
            const loose = a instanceof Map ? (y) => eq(x[0], y[0]) && eq(x[1], y[1]) : (y) => eq(x, y);
            let i = rest.findIndex(same);
            if (i < 0) i = rest.findIndex(loose);
            if (i < 0) return false;
            rest.splice(i, 1);
        }
    } else if (!Array.isArray(a) && typeof a[Symbol.iterator] === 'function' && typeof b[Symbol.iterator] === 'function' && a.constructor === b.constructor && !(a instanceof String)) {
        if (!eq([...a], [...b])) return false;
    }
    if (Array.isArray(a) && a.length !== b.length) return false;
    const subset = o.subset === true && !Array.isArray(a);
    const has = (x, k) => Object.prototype.hasOwnProperty.call(x, k);
    const keys = (x) => [...Object.keys(x), ...Object.getOwnPropertySymbols(x).filter((k) => Object.prototype.propertyIsEnumerable.call(x, k))];
    for (const k of keys(b)) {
        if (subset ? !(k in a) : !has(a, k) && (o.strict || b[k] !== undefined)) return false;
        if (!eq(a[k], b[k])) return false;
    }
    if (!subset) for (const k of keys(a)) if (!has(b, k) && (o.strict || a[k] !== undefined)) return false;
    return true;
}
function outerEquals(a, b, custom = [], strict = false) { return equals(a, b, { strict: !!strict, testers: custom }); }

// ---- asymmetric matchers ----
class Asymmetric {
    constructor(name, check, { sample, text, args } = {}) {
        this.asymmetricMatch = check;
        Object.defineProperty(this, kAsymmetric, { value: { name, sample, text, args } });
    }
    toString() { return this[kAsymmetric].name; }
    toAsymmetricMatcher() { return printBun(this); }
    [Symbol.for('nodejs.util.inspect.custom')]() { return printBun(this); }
}
function isA(v, Ctor) {
    if (Ctor === Object) return typeof v === 'object' && v !== null;
    if (Ctor === Array) return Array.isArray(v);
    const primitive = { number: Number, string: String, boolean: Boolean, function: Function, symbol: Symbol, bigint: BigInt }[typeof v];
    return primitive === Ctor || v instanceof Ctor;
}
const patternOf = (re) => (re instanceof RegExp ? re : new RegExp(re));
const matches = (re, s) => { re.lastIndex = 0; return re.test(s); };
/// The factories of the matchers that expect, expect.not, expect.resolvesTo and expect.rejectsTo have.
const kFactories = {
    arrayContaining(list) {
        if (!Array.isArray(list)) throw new TypeError(`You must provide an array to ${this}, not '${typeof list}'.`);
        return ['ArrayContaining', (v) => Array.isArray(v) && list.every((e) => v.some((x) => equals(x, e))), { sample: list }];
    },
    objectContaining(sample) {
        if (!isObject(sample)) throw new TypeError(`You must provide an object to ${this}, not '${typeof sample}'.`);
        const keys = Reflect.ownKeys(sample);
        return ['ObjectContaining', (v) => isObject(v) && keys.every((k) => k in v && equals(v[k], sample[k])), { sample }];
    },
    stringContaining: (s) => ['StringContaining', (v) => typeof v === 'string' && v.includes(s), { sample: s }],
    stringMatching: (re) => ['StringMatching', (v) => typeof v === 'string' && matches(patternOf(re), v), { sample: patternOf(re) }],
    toSatisfy: (fn, message) => ['ToSatisfy', (v) => !!fn(v), { text: message === undefined ? `ToSatisfy ${fmt(fn)}` : `ToSatisfy ${message}` }],
    closeTo(n, digits = 2) {
        const pass = (v) => typeof v === 'number' && (v === n || Math.abs(v - n) < 10 ** -digits / 2);
        return ['NumberCloseTo', pass, { text: `NumberCloseTo ${n} (${digits} digit${digits === 1 ? '' : 's'})` }];
    },
};
/// A set of these factories. `wrap(check)` changes what a match means, `prefix` how it prints.
function factories(prefix, wrap) {
    const make = (name, check, how) => {
        if (prefix === '') return new Asymmetric(name, wrap(check), how);
        if (prefix === 'Not') return new Asymmetric('Not' + name, wrap(check), { ...how, text: how.text && 'Not' + how.text });
        return new Asymmetric(name, wrap(check), { text: prefix + printBun(new Asymmetric(name, check, how)) });
    };
    const out = {};
    for (const name of Object.keys(kFactories)) out[name] = (...args) => make(...kFactories[name].apply('expect.' + name, args));
    out.any = (Ctor) => {
        if (typeof Ctor !== 'function') throw new TypeError('any() expects to be passed a constructor function. Please pass one or use anything() to match any object.');
        return make('Any', (v) => isA(v, Ctor), { text: `Any<${Ctor.name}>` });
    };
    out.anything = () => make('Anything', (v) => v !== null && v !== undefined, { text: 'Anything' });
    return out;
}
const kPlain = (check) => check, kNot = (check) => (v) => !check(v);
/// A match of what a promise settles to; 1: it resolved, 2: it rejected.
const settles = (how) => (check) => (v) => {
    const s = native.promiseState(v);
    if (s === undefined) return false;
    v.then(undefined, () => {});
    if (s[0] === 0) throw new Waits(v);
    return s[0] === how && check(s[1]);
};

const customMatchers = {};
function addMatchers(expect, matchers) {
    for (const [name, matcher] of Object.entries(matchers)) {
        if (typeof matcher !== 'function') throw new TypeError(`expect.extend: \`${name}\` is not a valid matcher. Must be a function, is "${typeof matcher}"`);
        customMatchers[name] = matcher;
        kMatchers[name] = function (...args) {
            const finish = (r) => {
                if (r === null || typeof r !== 'object' || !('pass' in r)) {
                    throw new Error(`Unexpected return from matcher function \`${name}\`.\nMatcher functions should return an object in the following format:\n  {message: string | function, pass: boolean}\n'${fmt(r)}' was returned`);
                }
                if (!!r.pass === this.negated) {
                    const message = typeof r.message === 'function' ? r.message() : r.message;
                    // (Bun's own `expect` puts the call first, with the matcher's parameters.)
                    const params = /\(([^()]*)\)/.exec(Function.prototype.toString.call(matcher));
                    const text = message === undefined ? 'No message was specified for this matcher.' : message;
                    throw new ExpectError(this.vitest ? text : `${this.head(params === null ? '' : params[1].split(',').slice(1).map((p) => p.trim()).join(', '))}\n\n${text}`, name);
                }
            };
            const r = matcher.call(matcherContext(this), this.actual, ...args);
            return isThenable(r) ? r.then(finish) : finish(r);
        };
        defineMatcher(name);
        for (const flavor of flavors) addAsymmetric(flavor, name);
    }
}
function addAsymmetric(expect, name) {
    const of = (negated) => (...args) => new Asymmetric(negated ? 'not.' + name : name, (v) => {
        const r = customMatchers[name].call(matcherContext({ negated, mode: null }), v, ...args);
        const s = native.promiseState(r);
        if (s !== undefined && s[0] === 0) throw new Waits(r);
        return !!(s === undefined ? r : s[1]).pass !== negated;
    }, { args });
    expect[name] = of(false);
    expect.not[name] = of(true);
}

const color = (code) => (...text) => (native.isatty && native.isatty(2) && !process.env.NO_COLOR ? `\x1b[${code}m${text.join(' ')}\x1b[39m` : text.join(' '));
const kUtils = {
    stringify: (v) => prettyFormat(v),
    printReceived: (v) => kUtils.RECEIVED_COLOR(fmt(v)),
    printExpected: (v) => kUtils.EXPECTED_COLOR(fmt(v)),
    diff(expected, received) {
        if (isAsymmetric(expected) || (typeof expected === typeof received && ['number', 'bigint', 'boolean'].includes(typeof expected))) return null;
        return lineDiff(printBun(expected), printBun(received));
    },
    printWithType: (name, value, print) => `${name} has type:  ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}\n${name} has value: ${print(value)}`,
    EXPECTED_COLOR: color('32'),
    RECEIVED_COLOR: color('31'),
    matcherHint(name, received = 'received', expected = 'expected', { isNot = false, promise = '', comment = '', secondArgument = '' } = {}) {
        return `expect(${received})${promise && '.' + promise}${isNot ? '.not' : ''}.${name}(${expected}${secondArgument && ', ' + secondArgument})${comment && ' // ' + comment}`;
    },
    iterableEquality: (a, b) => (isObject(a) && isObject(b) && !Array.isArray(a) && typeof a[Symbol.iterator] === 'function' ? equals(a, b) : undefined),
    subsetEquality: (a, b) => (isObject(b) && !Array.isArray(b) ? equals(a, b, { subset: true }) : undefined),
};
/// What `this` is in a matcher of expect.extend().
function matcherContext(of) {
    const { negated, mode, vitest } = of;
    const now = stateOf(state.running(), vitest);
    return Object.assign(now, { isNot: negated, promise: mode || '', customTesters: testers, equals: outerEquals, utils: kUtils });
}
function stateOf(rec, vitest) {
    return { assertionCalls: rec.expectCalls, currentTestName: nameOf(rec, vitest), expectedAssertionsNumber: rec.assertionsExpected,
        isExpectingAssertions: rec.hasAssertions, suppressedErrors: [], testPath: state.currentFile };
}
const nameOf = (rec, vitest) => (rec.testName === null ? undefined : rec.testName.join(vitest || rec.vitest ? ' > ' : ' '));

// ---- the matchers ----
/// Each runs with a Check as `this`: `check(pass, args, body)` fails with "expect(received).name(args)" and the body.
const kMatchers = {
    toBe(expected) {
        this.check(isAsymmetric(expected) ? equals(this.actual, expected) : Object.is(this.actual, expected), 'expected', () => {
            if (this.negated) return `Expected: not ${fmt(expected)}`;
            if (typeof expected === 'string' && typeof this.actual === 'string') return compared(printBun(expected), printBun(this.actual));
            const e = fmt(expected), a = fmt(this.actual);
            return `Expected: ${e}\nReceived: ${e === a && isObject(this.actual) ? 'serializes to the same string' : a}`;
        });
    },
    toEqual(expected) { this.checkEqual(equals(this.actual, expected, kLoose), expected); },
    toStrictEqual(expected) { this.checkEqual(equals(this.actual, expected, kStrict), expected); },
    toMatchObject(expected) {
        const wrong = !isObject(this.actual) && typeof this.actual !== 'function' ? 'received' : !isObject(expected) ? 'expected' : null;
        if (wrong !== null && !(this.vitest && this.negated)) this.fail('expected', `Matcher error: ${wrong} value must be a non-null object`);
        this.checkEqual(wrong === null && equals(this.actual, expected, { subset: true }), expected);
    },
    pass(message = 'passes by .pass() assertion') { this.check(true, '', () => message); },
    fail(message = 'fails by .fail() assertion') { if (!this.negated) throw new ExpectError(message, 'fail'); },
    toBeCloseTo(n, digits = 2) {
        const difference = Math.abs(this.actual - n), limit = 10 ** -digits / 2;
        this.check(Object.is(this.actual, n) || difference < limit, 'expected, precision', () =>
            `Expected: ${this.not}${n}\nReceived: ${this.actual}\n\nExpected precision: ${digits}\nExpected difference: ${this.negated ? '>=' : '<'} ${limit}\nReceived difference: ${difference}`);
    },
    toBeWithin(lo, hi) {
        this.check(this.actual >= lo && this.actual < hi, 'start, end', () => `Expected: ${this.not}between ${lo} (inclusive) and ${hi} (exclusive)\nReceived: ${fmt(this.actual)}`);
    },
    toBeOneOf(list) {
        const items = [...list];
        this.check(items.some((x) => equals(this.actual, x)), 'expected', () => `Expected to ${this.not}be one of: ${fmt(list)}\nReceived: ${fmt(this.actual)}`);
    },
    toBeInstanceOf(C) {
        if (typeof C !== 'function') throw new Error(`Expected value must be a function: ${fmt(C)}`);
        this.check(this.actual instanceof C, 'expected', () => `Expected constructor: ${this.not}${fmt(C)}\nReceived value: ${fmt(this.actual)}`);
    },
    toBeTypeOf(type) {
        this.check(typeof this.actual === type, '', () => `Expected type: ${this.not}${fmt(type)}\nReceived type: ${fmt(typeof this.actual)}\nReceived value: ${fmt(this.actual)}`);
    },
    toContain(item) {
        let pass;
        if (typeof this.actual === 'string' && (typeof item === 'string' || this.vitest)) pass = this.actual.includes(item);
        else if (isObject(this.actual) && this.actual.classList && isDomNode(this.actual) === false && typeof this.actual.contains === 'function') pass = this.actual.contains(item);
        else if (isDomNode(this.actual)) pass = this.actual.contains(item);
        else if (isObject(this.actual) && typeof this.actual[Symbol.iterator] === 'function') pass = [...this.actual].some((x) => Object.is(x, item) || (x === 0 && item === 0));
        else throw new Error('Received value must be an array type, or both received and expected values must be strings.');
        this.check(pass, 'expected', () => `Expected to ${this.not}contain: ${fmt(item)}\nReceived: ${fmt(this.actual)}`);
    },
    toContainEqual(item) {
        this.check(this.actual != null && [...this.actual].some((x) => equals(x, item)), 'expected', () => `Expected to ${this.not}contain: ${fmt(item)}\nReceived: ${fmt(this.actual)}`);
    },
    toHaveLength(n) {
        if (this.actual == null || (typeof this.actual.length !== 'number' && !(this.actual instanceof Map || this.actual instanceof Set || typeof this.actual.size === 'number')))
            throw new Error(`Received value does not have a length property: ${fmt(this.actual)}`);
        const length = typeof this.actual.length === 'number' ? this.actual.length : this.actual.size;
        this.check(length === n, 'expected', () => `Expected length: ${this.not}${n}\nReceived length: ${length}`);
    },
    toHaveProperty(at, ...value) {
        if (this.vitest && this.actual == null) throw new TypeError(`Cannot convert undefined or null to object`);
        const parts = Array.isArray(at) ? at : this.vitest && Object.prototype.hasOwnProperty.call(this.actual, at) ? [at]
            : String(at).replace(/\[([^\]]*)\]/g, (m, key, i) => (i === 0 ? '' : '.') + key).split('.');
        let cur = this.actual, found = true;
        for (const p of parts) {
            if (cur != null && p in Object(cur)) cur = cur[p];
            else { found = false; break; }
        }
        this.check(found && (value.length === 0 || equals(cur, value[0])), value.length ? 'path, value' : 'path', () => {
            if (this.negated) return value.length ? `Expected path: ${fmt(at)}\n\nExpected value: not ${fmt(value[0])}` : `Expected path: not ${fmt(at)}\n\nReceived value: ${fmt(cur)}`;
            if (found) return compared(printBun(value[0]), printBun(cur));
            return `Expected path: ${fmt(at)}\n\n${value.length ? `Expected value: ${fmt(value[0])}\n\n` : ''}Unable to find property`;
        });
    },
    toMatch(re) {
        if (typeof this.actual !== 'string') throw new Error(`Received value must be a string: ${fmt(this.actual)}`);
        this.check(re instanceof RegExp ? matches(re, this.actual) : this.actual.includes(re), 'expected', () => `Expected substring or pattern: ${this.not}${re instanceof RegExp ? re : fmt(re)}\nReceived: ${fmt(this.actual)}`);
    },
    toEqualIgnoringWhitespace(s) {
        this.check(String(this.actual).replace(/\s/g, '') === String(s).replace(/\s/g, ''), 'expected', () => `Expected: ${this.not}${fmt(s)}\nReceived: ${fmt(this.actual)}`);
    },
    toStartWith(s) { this.check(typeof this.actual === 'string' && this.actual.startsWith(s), 'expected', () => `Expected to ${this.not}start with: ${fmt(s)}\nReceived: ${fmt(this.actual)}`); },
    toEndWith(s) { this.check(typeof this.actual === 'string' && this.actual.endsWith(s), 'expected', () => `Expected to ${this.not}end with: ${fmt(s)}\nReceived: ${fmt(this.actual)}`); },
    toInclude(s) { this.check(typeof this.actual === 'string' && this.actual.includes(s), 'expected', () => `Expected to ${this.not}include: ${fmt(s)}\nReceived: ${fmt(this.actual)}`); },
    toIncludeRepeated(s, times) {
        if (typeof times !== 'number' || times < 0 || !Number.isInteger(times)) throw new Error('toIncludeRepeated() requires the second argument to be a number');
        const count = typeof this.actual === 'string' ? (s === '' ? this.actual.length : this.actual.split(s).length - 1) : -1;
        this.check(count === times, 'expected', () => `Expected to ${this.not}include: ${fmt(s)} ${times} time${times === 1 ? '' : 's'}\nReceived: ${fmt(this.actual)}`);
    },
    toSatisfy(fn) {
        if (typeof fn !== 'function') throw new Error('toSatisfy() argument must be a function');
        const r = fn(this.actual);
        const finish = (v) => this.check(!!v, 'expected', () => `Expected: ${this.not}${fmt(fn)}\nReceived: ${fmt(this.actual)}`);
        return this.vitest && isThenable(r) ? r.then(finish) : finish(r);
    },
    toThrow(...args) {
        const expected = args[0];
        const finish = (thrown, error) => {
            let pass = thrown, wanted, got, not = this.not;
            if (args.length !== 0 && expected !== undefined) {
                const message = isObject(error) && error.message !== undefined ? String(error.message) : String(error);
                got = `Received message: ${fmt(message)}`;
                if (typeof expected === 'string') { pass = thrown && message.includes(expected); wanted = `Expected substring: ${not}${fmt(expected)}`; }
                else if (expected instanceof RegExp) { pass = thrown && matches(expected, message); wanted = `Expected pattern: ${not}${expected}`; }
                else if (isAsymmetric(expected)) { pass = thrown && equals(error, expected); wanted = `Expected value: ${not}${fmt(expected)}`; got = `Received value: ${fmt(error)}`; }
                else if (typeof expected === 'function') {
                    pass = thrown && error instanceof expected;
                    wanted = `Expected constructor: ${not}${expected.name}`;
                    got = `Received constructor: ${isObject(error) && error.constructor ? error.constructor.name : typeof error}\n\n${got}`;
                } else if (isObject(expected)) { pass = thrown && equals(message, expected.message); wanted = `Expected message: ${not}${fmt(expected.message)}`; }
                else { pass = thrown && equals(error, expected); wanted = `Expected value: ${not}${fmt(expected)}`; got = `Received value: ${fmt(error)}`; }
            }
            this.check(pass, wanted === undefined ? '' : 'expected', () => {
                if (!thrown) return `${wanted === undefined ? '' : wanted + '\n\n'}Received function did not throw\nReceived value: ${fmt(error)}`;
                if (wanted !== undefined) return `${wanted}\n${got}`;
                return error instanceof Error ? `Error name: ${fmt(error.name)}\nError message: ${fmt(error.message)}` : `Thrown value: ${fmt(error)}`;
            });
        };
        if (this.mode === 'rejects') return finish(true, this.actual);
        // (Bun takes an Error that a promise resolved to for a thrown one.)
        if (this.actual instanceof Error && !this.vitest) return finish(true, this.actual);
        if (typeof this.actual !== 'function') {
            if (this.mode === 'resolves') return finish(false, this.actual);
            throw new Error(`Expected value must be a function: ${fmt(this.actual)}`);
        }
        let result;
        try { result = this.actual(); } catch (e) { return finish(true, e); }
        const s = native.promiseState(result);
        if (s === undefined) return finish(false, result);
        result.then(undefined, () => {});
        if (s[0] === 0) return result.then((v) => finish(false, v), (e) => finish(true, e));
        return finish(s[0] === 2, s[1]);
    },

    // ---- mock functions ----
    toHaveBeenCalled() { const n = this.mock.calls.length; this.check(n > 0, '', () => `Expected number of calls: ${this.negated ? '0' : '>= 1'}\nReceived number of calls: ${n}`); },
    toHaveBeenCalledOnce() { const n = this.mock.calls.length; this.check(n === 1, 'expected', () => `Expected number of calls: ${this.not}1\nReceived number of calls: ${n}`); },
    toHaveBeenCalledTimes(times) { const n = this.mock.calls.length; this.check(n === times, 'expected', () => `Expected number of calls: ${this.not}${times}\nReceived number of calls: ${n}`); },
    toHaveBeenCalledWith(...args) {
        const { calls } = this.mock;
        this.check(calls.some((c) => equals(c, args)), '...expected', () => {
            if (this.negated) return `Expected mock function not to have been called with: ${fmt(args)}\nBut it was.`;
            return calls.length === 0 ? `Expected: ${fmt(args)}\nBut it was not called.` : `${listed(args, calls)}\n\n    Number of calls: ${calls.length}`;
        });
    },
    toHaveBeenLastCalledWith(...args) {
        const { calls } = this.mock, last = calls[calls.length - 1];
        this.check(calls.length > 0 && equals(last, args), '...expected', () => this.calledBody(args, last, calls.length > 0));
    },
    toHaveBeenNthCalledWith(n, ...args) {
        if (!(Number.isInteger(n) && n > 0)) throw new Error('toHaveBeenNthCalledWith() requires a positive integer argument');
        const { calls } = this.mock;
        this.check(calls.length >= n && equals(calls[n - 1], args), 'n, ...expected', () => `Call #${n}:\n${this.calledBody(args, calls[n - 1], calls.length >= n)}`);
    },
    toHaveBeenCalledExactlyOnceWith(...args) {
        const { calls } = this.mock;
        this.check(calls.length === 1 && equals(calls[0], args), '...expected', () =>
            `${this.negated || calls.length === 1 ? this.calledBody(args, calls[0], true) : `Expected: ${fmt(args)}`}\n\nExpected number of calls: ${this.not}1\nReceived number of calls: ${calls.length}`);
    },
    toHaveBeenCalledBefore(other, fail = true) { this.checkOrder(other, fail, true); },
    toHaveBeenCalledAfter(other, fail = true) { this.checkOrder(other, fail, false); },
};

/// The calls or results of a mock, one to a line.
function listed(expected, received) {
    return `    Expected: ${fmt(expected)}\n    Received:\n${received.map((c, i) => `              ${i + 1}: ${fmt(c)}`).join('\n')}`;
}
const orderOf = (fn) => fn.mock.invocationCallOrder[0];

const kChecks = {
    toBeNull: [(v) => v === null], toBeUndefined: [(v) => v === undefined], toBeDefined: [(v) => v !== undefined], toBeNaN: [(v) => Number.isNaN(v)],
    toBeTruthy: [(v) => !!v], toBeFalsy: [(v) => !v], toBeNil: [(v) => v === null || v === undefined], toBeTrue: [(v) => v === true], toBeFalse: [(v) => v === false],
    toBeArray: [(v) => Array.isArray(v)], toBeArrayOfSize: [(v, n) => Array.isArray(v) && v.length === n],
    toBeString: [(v) => typeof v === 'string' || v instanceof String], toBeNumber: [(v) => typeof v === 'number' || v instanceof Number],
    toBeBoolean: [(v) => typeof v === 'boolean' || v instanceof Boolean], toBeSymbol: [(v) => typeof v === 'symbol'], toBeFunction: [(v) => typeof v === 'function'],
    toBeObject: [(v) => isObject(v) || typeof v === 'function', 'Expected value to be an object'],
    toBeDate: [(v) => v instanceof Date], toBeValidDate: [(v) => v instanceof Date && !Number.isNaN(v.getTime())],
    toBeInteger: [(v) => Number.isInteger(v)], toBeFinite: [(v) => Number.isFinite(v)],
    toBePositive: [(v) => typeof v === 'number' && Math.round(v) > 0 && v !== Infinity], toBeNegative: [(v) => typeof v === 'number' && Math.round(v) < 0 && v !== -Infinity],
    toBeOdd: [(v) => (typeof v === 'bigint' ? v % 2n !== 0n : Number.isInteger(v) && v % 2 !== 0)],
    toBeEven: [(v) => (typeof v === 'bigint' ? v % 2n === 0n : Number.isInteger(v) && v % 2 === 0)],
    toBeEmpty: [(v) => {
        if (typeof v === 'string' || Array.isArray(v) || ArrayBuffer.isView(v)) return v.length === 0;
        if (v instanceof Map || v instanceof Set || typeof (v && v.size) === 'number') return v.size === 0;
        if (!isObject(v)) throw new Error(`Expected value to be a string, object, or iterable\n\nReceived: ${fmt(v)}`);
        if (typeof v[Symbol.iterator] === 'function') { for (const x of v) return false; return true; }
        return Object.keys(v).length === 0;
    }, 'Expected value to be empty'],
    toBeEmptyObject: [(v) => isObject(v) && !Array.isArray(v) && !(v instanceof Map || v instanceof Set) && Object.keys(v).length === 0],
};
for (const [name, [pass, what]] of Object.entries(kChecks)) {
    kMatchers[name] = function (...args) {
        this.check(pass(this.actual, ...args), '', () => `${what === undefined ? '' : what.replace(' to', this.negated ? ' not to' : ' to') + '\n\n'}Received: ${fmt(this.actual)}`);
    };
}
for (const [name, op, sign] of [['toBeGreaterThan', (a, b) => a > b, '>'], ['toBeGreaterThanOrEqual', (a, b) => a >= b, '>='], ['toBeLessThan', (a, b) => a < b, '<'], ['toBeLessThanOrEqual', (a, b) => a <= b, '<=']]) {
    kMatchers[name] = function (n) {
        for (const v of [this.actual, n]) if (typeof v !== 'number' && typeof v !== 'bigint') throw new Error('Expected and actual values must be numbers or bigints');
        this.check(op(this.actual, n), 'expected', () => `Expected: ${this.not}${sign} ${fmt(n)}\nReceived: ${fmt(this.actual)}`);
    };
}
// The keys and the values of an object.
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const hasValue = (o, v) => Object.values(o).some((x) => equals(x, v));
for (const [name, pass, what] of [
    ['toContainKey', (o, k) => hasKey(o, k), 'contain'], ['toContainKeys', (o, ks) => ks.every((k) => hasKey(o, k)), 'contain'],
    ['toContainAllKeys', (o, ks) => Object.keys(o).length === ks.length && ks.every((k) => hasKey(o, k)), 'contain all keys'],
    ['toContainAnyKeys', (o, ks) => ks.some((k) => hasKey(o, k)), 'contain'], ['toContainValue', hasValue, 'contain'],
    ['toContainValues', (o, vs) => vs.every((v) => hasValue(o, v)), 'contain'],
    ['toContainAllValues', (o, vs) => Object.values(o).length === vs.length && vs.every((v) => hasValue(o, v)), 'contain all values'],
    ['toContainAnyValues', (o, vs) => vs.some((v) => hasValue(o, v)), 'contain any of the following values']]) {
    kMatchers[name] = function (wanted) {
        this.check(this.actual != null && pass(this.actual, wanted), 'expected', () =>
            `Expected to ${this.not}${what}: ${fmt(wanted)}\nReceived: ${fmt(name === 'toContainAllKeys' && isObject(this.actual) ? Object.keys(this.actual) : this.actual)}`);
    };
}
// What a mock returned, and what the promises it returned settled to.
for (const [word, noun, all, good] of [['Returned', 'returns', (m) => m.results, 'return'], ['Resolved', 'resolved promises', (m) => m.settledResults, 'fulfilled']]) {
    const count = (m) => all(m).filter((r) => r.type === good).length;
    const is = (r, v) => r !== undefined && r.type === good && equals(r.value, v);
    const shown = (r) => (r === undefined ? 'nothing' : r.type === good ? fmt(r.value) : r.type === 'incomplete' ? 'a call that has not ended' : `an error: ${printBun(r.value)}`);
    const successful = word === 'Returned' ? 'succesful returns' : noun;
    const add = (name, fn) => { kMatchers[name] = fn; };
    add(`toHave${word}`, function () {
        const m = this.mock, n = count(m);
        this.check(n > 0, '', () => `Expected number of ${successful}: ${this.negated ? '0' : '>= 1'}\nReceived number of ${successful}: ${n}\nReceived number of calls: ${m.calls.length}`);
    });
    add(`toHave${word}Times`, function (times) {
        const m = this.mock, n = count(m);
        this.check(n === times, 'expected', () => `Expected number of ${successful}: ${this.negated ? '!=' : '=='} ${times}\nReceived number of ${successful}:    ${n}\nReceived number of calls:                ${m.calls.length}`);
    });
    add(`toHave${word}With`, function (v) {
        const results = all(this.mock);
        this.check(results.some((r) => is(r, v)), 'expected', () => (this.negated ? `Expected: not ${fmt(v)}`
            : `    Expected: ${fmt(v)}\n    Received:\n${results.map((r, i) => `              ${i + 1}: ${shown(r)}`).join('\n')}\n\n    Number of ${noun}: ${count(this.mock)}`));
    });
    add(`toHaveLast${word}With`, function (v) {
        const results = all(this.mock), last = results[results.length - 1];
        this.check(is(last, v), 'expected', () => `Expected: ${this.not}${fmt(v)}\nReceived: ${shown(last)}`);
    });
    add(`toHaveNth${word}With`, function (n, v) {
        if (!(Number.isInteger(n) && n > 0)) throw new Error(`toHaveNth${word}With() requires a positive integer argument`);
        const r = all(this.mock)[n - 1];
        this.check(is(r, v), 'n, expected', () => `Call ${n}:\nExpected: ${this.not}${fmt(v)}\nReceived: ${shown(r)}`);
    });
}
for (const [alias, name] of Object.entries({ toThrowError: 'toThrow', toBeCalled: 'toHaveBeenCalled', toBeCalledTimes: 'toHaveBeenCalledTimes', toBeCalledWith: 'toHaveBeenCalledWith',
    lastCalledWith: 'toHaveBeenLastCalledWith', nthCalledWith: 'toHaveBeenNthCalledWith', toReturn: 'toHaveReturned', toReturnTimes: 'toHaveReturnedTimes', toReturnWith: 'toHaveReturnedWith',
    lastReturnedWith: 'toHaveLastReturnedWith', nthReturnedWith: 'toHaveNthReturnedWith' })) kMatchers[alias] = kMatchers[name];
Object.assign(kMatchers, snapshotMatchers({ equals }));

// ---- one assertion ----
/// `actual` with one matcher: the messages, and what the matchers use.
class Check {
    constructor(of, name) { Object.assign(this, of); this.name = name; }
    get not() { return this.negated ? 'not ' : ''; }
    head(args) {
        if (this.message !== undefined) return this.message;
        return `expect(received).${this.shownMode === undefined ? '' : this.shownMode + '.'}${this.negated ? 'not.' : ''}${this.name}(${args})`;
    }
    fail(args, body) { throw new ExpectError(`${this.head(args)}\n\n${body}\n`, this.name); }
    check(pass, args, body) { if (pass === this.negated) this.fail(args, body()); }
    checkEqual(pass, expected) {
        this.check(pass, 'expected', () => (this.negated ? `Expected: not ${printBun(expected)}` : compared(printBun(expected), printBun(this.actual))));
    }
    get mock() {
        if (typeof this.actual !== 'function' || this.actual._isMockFunction !== true) throw new Error(`Expected value must be a mock function: ${fmt(this.actual)}`);
        return this.actual.mock;
    }
    calledBody(expected, received, called) {
        if (this.negated) return `Expected: not ${fmt(expected)}`;
        return called ? lineDiff(printBun(expected), printBun(received)) : `Expected: ${fmt(expected)}\nBut it was not called.`;
    }
    checkOrder(other, fail, before) {
        void this.mock;
        if (typeof other !== 'function' || other._isMockFunction !== true) throw new Error(`Expected value must be a mock function: ${fmt(other)}`);
        const mine = orderOf(this.actual), theirs = orderOf(other);
        // The one that has to come first was never called: `fail` says what that means.
        const pass = (before ? mine : theirs) === undefined ? !fail : (before ? theirs : mine) === undefined ? before : before ? mine < theirs : mine > theirs;
        this.check(pass, 'expected', () => `Expected ${this.actual.getMockName() || 'mock'} ${this.not}to have been called ${before ? 'before' : 'after'} ${other.getMockName() || 'mock'}\n`
            + `Position of its first call: ${mine === undefined ? 'not called' : mine}\nPosition of the first call of the other: ${theirs === undefined ? 'not called' : theirs}`);
    }
}

const kOf = Symbol('of');
class Assertion {
    constructor(of) { Object.defineProperty(this, kOf, { value: of }); }
    get not() { const of = this[kOf]; return new this.constructor({ ...of, negated: of.vitest ? true : !of.negated }); }
    get resolves() { return this[kOf].poll ? undefined : new this.constructor({ ...this[kOf], mode: 'resolves' }); }
    get rejects() { return this[kOf].poll ? undefined : new this.constructor({ ...this[kOf], mode: 'rejects' }); }
}
function defineMatcher(name) {
    Object.defineProperty(Assertion.prototype, name, { value: { [name](...args) { return start(this[kOf], name, args); } }[name], writable: true, configurable: true });
}
for (const name of Object.keys(kMatchers)) defineMatcher(name);

const kNoPoll = new Set(['toThrow', 'toThrowError', 'toMatchSnapshot', 'toMatchInlineSnapshot', 'toThrowErrorMatchingSnapshot', 'toThrowErrorMatchingInlineSnapshot', 'toMatchFileSnapshot']);

function start(of, name, args) {
    const rec = of.record || state.running();
    rec.expectCalls++;
    // (The place of the call: a failure that comes later is shown there.)
    const at = of.poll || of.mode !== null ? new Error() : null;
    if (at !== null) of = { ...of, at };
    const placed = (e) => {
        if (at !== null && e instanceof ExpectError && !String(e.stack).split('\n').some((l) => /^\s+at /.test(l) && !l.includes('pechka:'))) e.stack = `${e.name}: ${e.message}\n${at.stack.split('\n').slice(1).join('\n')}`;
        return e;
    };
    const soft = of.soft && rec.task !== null;
    let result;
    try {
        result = of.poll ? poll(of, name, args) : of.mode !== null ? settle(of, name, args) : run(of, name, args);
    } catch (e) {
        if (!soft) throw e;
        rec.soft.push(e);
        return undefined;
    }
    if (!isThenable(result)) return of.mode !== null ? Promise.resolve() : undefined;
    return track(rec, result.then(undefined, (e) => {
        placed(e);
        if (!soft) throw e;
        rec.soft.push(e);
    }));
}

/// A promise of an assertion. The test waits for it when the program does not; a failure is the program's when it does.
function track(rec, promise) {
    const mine = { promise };
    rec.pending.add(mine);
    promise.catch(() => {});
    const used = (method) => (...args) => { rec.pending.delete(mine); return promise[method](...args); };
    return Object.create(Promise.prototype, { then: { value: used('then') }, catch: { value: used('catch') }, finally: { value: used('finally') } });
}

function run(of, name, args) {
    try {
        return kMatchers[name].apply(new Check(of, name), args);
    } catch (e) {
        if (!(e instanceof Waits)) throw e;
        return e.promise.then(() => run(of, name, args), () => run(of, name, args));
    }
}

/// `.resolves` and `.rejects`: the matcher on what the promise settles to.
function settle(of, name, args) {
    let { actual } = of;
    const wrong = (body) => new Check({ ...of, shownMode: of.mode }, name).fail(args.length ? 'expected' : '', body);
    if (typeof actual === 'function') {
        try { actual = actual(); } catch (e) { actual = Promise.reject(e); }
    }
    if (!isThenable(actual)) wrong(`Expected promise\nReceived: ${fmt(of.actual)}`);
    const settled = (how) => (v) => {
        if (how !== of.mode) wrong(`Expected promise that ${of.mode}\nReceived promise that ${how === 'resolves' ? 'resolved' : 'rejected'}: ${fmt(actual)}`);
        return run({ ...of, actual: v }, name, args);
    };
    const s = of.vitest ? undefined : native.promiseState(actual);
    if (s === undefined || s[0] === 0) return actual.then(settled('resolves'), settled('rejects'));
    actual.then(undefined, () => {});
    return settled(s[0] === 1 ? 'resolves' : 'rejects')(s[1]);
}

const wait = (ms) => new Promise((resolve) => kRealTimeout(resolve, ms));
async function poll(of, name, args) {
    if (kNoPoll.has(name)) throw new SyntaxError(`expect.poll() is not supported in combination with .${name}(). Use vi.waitFor() if your assertion condition is unstable.`);
    const { interval: every = 50, timeout = 1000 } = of.poll;
    const end = kRealNow() + timeout;
    let error;
    for (;;) {
        let late = false;
        const left = Math.max(end - kRealNow(), 0);
        // (With fake timers, their clock moves on too.)
        require('internal/fake_timers').advanceIfFake(every);
        const attempt = (async () => run({ ...of, actual: await of.actual() }, name, args))();
        try {
            // (An attempt that never ends does not hold up the end.)
            await Promise.race([attempt, wait(left).then(() => { late = true; })]);
            if (!late) return;
            attempt.catch(() => {});
            await Promise.race([attempt, wait(0)]);
        } catch (e) { error = e; }
        if (late || kRealNow() + every > end) break;
        await wait(every);
    }
    throw error || new Error(`expect.poll() timed out in ${timeout}ms`);
}

// ---- expect itself ----
const flavors = [];
/// The testers and serializers that a test file added itself: they go when it ends. Those of a preload script, or of a
/// module that test files import, stay.
const ofFile = new Set();
function ownedByFile(list) {
    const site = callSite(new Error().stack);
    if (site !== null && site.file === state.currentFile) for (const x of list) ofFile.add(x);
}
/// The `expect` of a module, or of a test's context (`record`).
function makeExpect(vitest, record) {
    const options = { negated: false, mode: null, soft: false, poll: null, vitest, record };
    const expect = (actual, message) => new Assertion({ ...options, actual, message });
    expect.soft = (actual, message) => new Assertion({ ...options, actual, message, soft: true });
    expect.poll = (fn, { interval, timeout, message } = {}) => {
        if (typeof fn !== 'function') throw new TypeError('expect.poll() expects a function');
        return new Assertion({ ...options, actual: fn, message, poll: { interval, timeout } });
    };
    const rec = () => record || state.running();
    Object.assign(expect, factories('', kPlain));
    expect.not = factories('Not', kNot);
    expect.resolvesTo = factories('promise resolved to ', settles(1));
    expect.rejectsTo = factories('promise rejected to ', settles(2));
    expect.assertions = (n) => {
        if (!(Number.isInteger(n) && n >= 0)) throw new TypeError(`Expected value must be a non-negative integer: ${fmt(n)}`);
        rec().assertionsExpected = n;
    };
    expect.hasAssertions = () => { rec().hasAssertions = true; };
    expect.extend = (matchers) => addMatchers(expect, matchers);
    expect.addEqualityTesters = (list) => {
        if (!Array.isArray(list)) throw new TypeError(`expect.addEqualityTesters: Must be set to an array of Testers. Was given a type of "${typeof list}"`);
        testers.push(...list);
        ownedByFile(list);
    };
    expect.addSnapshotSerializer = (serializer) => {
        serializers.unshift(serializer);
        ownedByFile([serializer]);
    };
    expect.unreachable = (message) => {
        if (message instanceof Error) throw message;
        const e = new ExpectError(message === undefined ? 'reached unreachable code' : message, 'unreachable');
        e.name = 'UnreachableError';
        throw e;
    };
    const kept = {};
    const kSet = { assertionCalls: 'expectCalls', expectedAssertionsNumber: 'assertionsExpected', isExpectingAssertions: 'hasAssertions' };
    expect.getState = () => Object.assign(kept, stateOf(rec(), vitest), rec().assertionsExpected !== null ? { isExpectingAssertions: false } : null);
    expect.setState = (values) => {
        for (const [k, v] of Object.entries(values)) if (Object.hasOwn(kSet, k)) rec()[kSet[k]] = v; else kept[k] = v;
    };
    for (const name of Object.keys(customMatchers)) addAsymmetric(expect, name);
    if (record === undefined) flavors.push(expect);
    return expect;
}

state.atFileEnd(() => {
    for (const list of [testers, serializers]) for (let i = list.length; i-- > 0;) if (ofFile.has(list[i])) list.splice(i, 1);
    ofFile.clear();
});

module.exports = { ExpectError, Assertion, Asymmetric, equals, makeExpect, nameOf, isThenable };
