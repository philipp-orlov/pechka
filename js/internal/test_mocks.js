// Mock functions, spies, mocked objects and stubs of bun:test and vitest. A mock made by `vi` follows Vitest where Vitest
// and Jest differ: a reset goes back to the original, and `fn.mock` stays the same object.
'use strict';

const state = require('internal/test_state');

const all = new Set();
let order = 0;
const kOwn = Symbol('mock');

/// What fn.mock holds: a list of each part of the calls.
function emptied(state) { return Object.assign(state, { calls: [], contexts: [], instances: [], invocationCallOrder: [], results: [] }); }
const makeCalls = () => Object.defineProperties(emptied({}), {
    lastCall: { get() { return this.calls[this.calls.length - 1]; } },
    settledResults: { get() {
        return this.results.map(({ type, value }) => {
            if (type !== 'return') return { type: type === 'throw' ? 'rejected' : 'incomplete', value };
            const s = native.promiseState(value);
            return s === undefined ? { type: 'fulfilled', value } : { type: ['incomplete', 'fulfilled', 'rejected'][s[0]], value: s[1] };
        });
    } },
});

function constructs(f) {
    try { Reflect.construct(Object, [], f); return true; } catch { return false; }
}

/// The methods of a mock function.
const kMethods = {
    get mock() { return this[kOwn].state; },
    getMockName() { const m = this[kOwn]; return m.name !== null ? m.name : m.vitest ? 'vi.fn()' : this.name; },
    mockName(name) { this[kOwn].name = name; return this; },
    getMockImplementation() { const m = this[kOwn]; return m.vi && m.once.length !== 0 ? m.once[0] : m.implementation; },
    mockImplementation(f) { this[kOwn].implementation = f; return this; },
    mockImplementationOnce(f) { this[kOwn].once.push(f); return this; },
    mockReturnValue(v) { return this.mockImplementation(function () { return v; }); },
    mockReturnValueOnce(v) { return this.mockImplementationOnce(function () { return v; }); },
    mockResolvedValue(v) { return this.mockImplementation(function () { return Promise.resolve(v); }); },
    mockResolvedValueOnce(v) { return this.mockImplementationOnce(function () { return Promise.resolve(v); }); },
    mockRejectedValue(v) { return this.mockImplementation(function () { return Promise.reject(v); }); },
    mockRejectedValueOnce(v) { return this.mockImplementationOnce(function () { return Promise.reject(v); }); },
    mockThrow(v) { return this.mockImplementation(function () { throw v; }); },
    mockThrowOnce(v) { return this.mockImplementationOnce(function () { throw v; }); },
    mockReturnThis() { return this.mockImplementation(function () { return this; }); },
    mockClear() {
        const m = this[kOwn];
        if (m.vi) emptied(m.state); else m.state = makeCalls();
        return this;
    },
    mockReset() {
        const m = this[kOwn];
        this.mockClear();
        m.implementation = m.vi ? m.original : undefined;
        m.once = [];
        m.name = null;
        return this;
    },
    mockRestore() { this.mockReset(); restore(this); },
    withImplementation(f, callback) {
        const m = this[kOwn], before = m.implementation, { once } = m;
        const back = () => { m.implementation = before; m.once = once; };
        m.implementation = f;
        m.once = [];
        let result;
        try { result = callback(); } catch (e) { back(); throw e; }
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') return result.then(back, (e) => { back(); throw e; });
        back();
        return m.vi ? this : undefined;
    },
    [Symbol.dispose]() { this.mockRestore(); },
};
const kPrototype = Object.create(Function.prototype, Object.getOwnPropertyDescriptors(kMethods));
Object.defineProperty(kPrototype, '_isMockFunction', { value: true });

function run(m, self, args, target) {
    const f = m.once.length !== 0 ? m.once.shift() : m.implementation;
    if (f === undefined) return undefined;
    if (target === undefined) return Reflect.apply(f, self, args);
    return constructs(f) ? Reflect.construct(f, args, target) : Reflect.apply(f, self, args);
}

/// A mock of `original` (or of nothing). `flavor`: { vi, vitest }.
function createMock(original, { vi = false, vitest = false } = {}) {
    const m = { state: makeCalls(), implementation: original, original, once: [], name: null, vi, vitest, restore: null, preloaded: state.preloading };
    const fn = function (...args) {
        const s = m.state, at = s.calls.length, result = { type: 'incomplete', value: undefined };
        s.calls.push(args);
        s.contexts.push(this);
        s.instances.push(this);
        s.invocationCallOrder.push(++order);
        s.results.push(result);
        try {
            const value = run(m, this, args, new.target);
            if (new.target !== undefined && value !== null && (typeof value === 'object' || typeof value === 'function')) s.instances[at] = s.contexts[at] = value;
            result.type = 'return';
            result.value = value;
            return value;
        } catch (e) {
            result.type = 'throw';
            result.value = e;
            throw e;
        }
    };
    Object.defineProperty(fn, kOwn, { value: m });
    if (typeof original === 'function') {
        // The name, and what else the function has on itself: a mocked class keeps its static members.
        for (const k of Reflect.ownKeys(original)) {
            if (k === 'prototype' || k === 'arguments' || k === 'caller' || k === kOwn) continue;
            Object.defineProperty(fn, k, Object.getOwnPropertyDescriptor(original, k));
        }
        if (original.prototype) fn.prototype = original.prototype;
    } else {
        Object.defineProperty(fn, 'name', { value: vi ? 'Mock' : 'mockConstructor', configurable: true });
    }
    Object.setPrototypeOf(fn, kPrototype);
    all.add(fn);
    return fn;
}
const isMock = (v) => typeof v === 'function' && v._isMockFunction === true;

/// Puts back what a spy took the place of.
function restore(fn) {
    const m = fn[kOwn];
    if (m.restore === null) return;
    m.restore();
    m.restore = null;
}

function spyOn(object, key, access, flavor) {
    if (object === null || (typeof object !== 'object' && typeof object !== 'function') || key === undefined) throw new Error('spyOn(target, prop) expects a target object and a property key');
    if (access !== undefined && access !== 'get' && access !== 'set') throw new Error(`spyOn(target, prop, accessType) expects accessType to be "get" or "set"`);
    const own = Object.getOwnPropertyDescriptor(object, key);
    let found = own;
    for (let o = Object.getPrototypeOf(object); found === undefined && o !== null; o = Object.getPrototypeOf(o)) found = Object.getOwnPropertyDescriptor(o, key);
    const enumerable = found === undefined || found.enumerable;
    const place = (d) => {
        if (own !== undefined && !own.configurable) {
            if (!own.writable || access !== undefined) throw new TypeError(`spyOn: the property ${String(key)} cannot be redefined`);
            object[key] = d.value;
        } else Object.defineProperty(object, key, { ...d, enumerable, configurable: true });
    };
    const back = () => {
        if (own === undefined) delete object[key];
        else if (own.configurable) Object.defineProperty(object, key, own);
        else object[key] = own.value;
    };
    let fn;
    if (access !== undefined) {
        if (found !== undefined && isMock(found[access])) return found[access];
        const plain = found === undefined || 'value' in found;
        let value = plain && found ? found.value : undefined;
        const get = plain ? function () { return value; } : found.get, set = plain ? function (v) { value = v; } : found.set;
        if ((access === 'get' ? get : set) === undefined) throw new Error(`Property \`${String(key)}\` does not have access type ${access}`);
        fn = createMock(access === 'get' ? get : set, flavor);
        place({ get: access === 'get' ? fn : get, set: access === 'set' ? fn : set });
    } else {
        const value = object[key];
        if (isMock(value)) return value;
        if (value !== undefined && typeof value !== 'function' && flavor.vitest) throw new TypeError(`vi.spyOn() can only spy on a function. Received ${typeof value}.`);
        fn = createMock(typeof value === 'function' ? value : value === undefined ? undefined : () => value, flavor);
        place({ value: fn, writable: true });
    }
    fn[kOwn].restore = back;
    return fn;
}

// ---- mocked objects ----
const kKept = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);
/// A deep mock of `value`: functions and classes become mocks, arrays empty; what is no plain object stays. With `spy` the
/// functions still run and the objects change in place.
function mockValue(value, flavor, spy = false, seen = new Map()) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (seen.has(value)) return seen.get(value);
    if (typeof value === 'function') {
        if (isMock(value)) return value;
        const fn = createMock(spy ? value : undefined, flavor);
        seen.set(value, fn);
        if (!spy) for (const k of ['name', 'length']) Object.defineProperty(fn, k, { value: value[k], configurable: true });
        for (const k of Reflect.ownKeys(value)) if (!kKept.has(k)) member(value, fn, k, flavor, spy, seen);
        // A class: the methods of its instances.
        if (value.prototype !== null && typeof value.prototype === 'object') {
            const proto = spy ? Object.create(value.prototype) : fn.prototype;
            for (const k of chainKeys(value.prototype)) member(value.prototype, proto, k, flavor, spy, seen);
            Object.defineProperty(proto, 'constructor', { value: fn, writable: true, configurable: true });
            fn.prototype = proto;
        }
        return fn;
    }
    if (Array.isArray(value)) {
        if (!spy) return [];
        seen.set(value, value);
        for (let i = 0; i < value.length; i++) value[i] = mockValue(value[i], flavor, spy, seen);
        return value;
    }
    const tag = Object.prototype.toString.call(value);
    if (tag !== '[object Object]' && tag !== '[object Module]') return value;
    const out = spy ? value : {};
    seen.set(value, out);
    for (const k of chainKeys(value)) member(value, out, k, flavor, spy, seen);
    return out;
}
function chainKeys(o) {
    const keys = new Set();
    for (; o !== null && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) for (const k of Reflect.ownKeys(o)) if (k !== 'constructor') keys.add(k);
    return keys;
}
function member(from, to, key, flavor, spy, seen) {
    let d, o = from;
    while ((d = Object.getOwnPropertyDescriptor(o, key)) === undefined) o = Object.getPrototypeOf(o);
    // (The exports of a module are getters: their values are mocked. Those of another object stay.)
    if (d.get !== undefined && Object.getPrototypeOf(from) !== null) {
        if (!spy) Object.defineProperty(to, key, { ...d, configurable: true });
        return;
    }
    const value = d.get !== undefined ? d.get.call(from) : d.value;
    const mocked = mockValue(value, flavor, spy, seen);
    if (to === from && mocked === value) return;
    try { Object.defineProperty(to, key, { value: mocked, writable: true, enumerable: d.enumerable, configurable: true }); } catch {}
}

// ---- stubs ----
const envs = new Map(), globals = new Map();
const kBooleanEnv = new Set(['PROD', 'DEV', 'SSR']);
function stubEnv(name, value) {
    if (!envs.has(name)) envs.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = kBooleanEnv.has(name) ? (value ? '1' : '') : String(value);
}
function unstubEnvs() {
    for (const [name, value] of envs) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    envs.clear();
}
function stubGlobal(name, value) {
    if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: true });
}
function unstubGlobals() {
    for (const [name, own] of globals) if (own === undefined) Reflect.deleteProperty(globalThis, name); else Object.defineProperty(globalThis, name, own);
    globals.clear();
}

// ---- waiting ----
const sleep = setTimeout;
async function waitFor(callback, options, until) {
    const { timeout = 1000, interval = 50 } = typeof options === 'number' ? { timeout: options } : options || {};
    const { advanceIfFake } = require('internal/fake_timers');
    const what = until ? 'vi.waitUntil' : 'vi.waitFor';
    const placed = new Error(`Timed out in ${what.slice(3)}!`);
    const end = native.now() + timeout;
    let last = null, over = false;
    const timedOut = new Promise((resolve) => sleep(() => { over = true; resolve(); }, timeout));
    while (!over) {
        advanceIfFake(interval);
        try {
            let value = callback();
            if (value !== null && typeof value === 'object' && typeof value.then === 'function') {
                await Promise.race([value, timedOut]);
                if (over && native.promiseState(value)?.[0] === 0) break;
                value = await value;
            }
            if (!until || value) return value;
        } catch (e) {
            if (until) throw e;
            last = e;
        }
        if (native.now() + interval > end) { await timedOut; break; }
        await new Promise((resolve) => sleep(resolve, interval));
    }
    throw last || placed;
}

const restoreAll = (keepCalls) => {
    for (const fn of all) if (fn[kOwn].restore !== null) if (keepCalls) { const m = fn[kOwn]; m.implementation = m.original; m.once = []; restore(fn); } else fn.mockRestore();
};
const clearAll = () => { for (const fn of all) fn.mockClear(); };
const resetAll = () => { for (const fn of all) fn.mockReset(); };

/// What the options clearMocks, mockReset, restoreMocks, unstubEnvs and unstubGlobals do before each test.
function beforeTest(config, vitest) {
    if (config.restoreMocks) restoreAll(false);
    if (config.mockReset) resetAll();
    else if (config.clearMocks === undefined ? vitest : config.clearMocks) for (const fn of all) if (!fn[kOwn].preloaded || config.clearMocks) fn.mockClear();
    if (config.unstubEnvs) unstubEnvs();
    if (config.unstubGlobals) unstubGlobals();
}

// At the end of a file: its spies and stubs go, and the calls. Those of a preload script stay for every file.
state.afterPreload(() => { envs.clear(); globals.clear(); });
state.atFileEnd(() => {
    for (const fn of all) {
        const m = fn[kOwn];
        if (m.preloaded) continue;
        restore(fn);
        fn.mockClear();
    }
    unstubEnvs();
    unstubGlobals();
    order = 0;
});

module.exports = { createMock, isMock, spyOn, mockValue, stubEnv, unstubEnvs, stubGlobal, unstubGlobals, waitFor, restoreAll, clearAll, resetAll, beforeTest };
