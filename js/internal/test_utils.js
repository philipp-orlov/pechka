// The objects `jest` and `vi`: mocks, module mocks, fake timers, stubs and waiting. `vi` of vitest differs from that of
// bun:test by its flavor only.
'use strict';

const state = require('internal/test_state');
const mocks = require('internal/test_mocks');
const timers = require('internal/fake_timers');
// (After the loader is there: a program outside `pechka test` may import bun:test too.)
const modules = () => require('internal/module_mocks');

/// The functions that move the fake clock: each gives `self`, the …Async ones a promise of `result`.
function movers(self, result) {
    const out = {};
    for (const [name, move] of Object.entries(timers.moves))
        out[name] = name.endsWith('Async') ? async (n) => { await move(n); return result; } : (n) => { move(n); return self; };
    return out;
}
const loading = () => state.current !== null;

function makeJest() {
    const flavor = {}, jest = {};
    const does = (fn) => (...args) => { fn(...args); return jest; };
    return Object.assign(jest, {
        fn: (implementation) => mocks.createMock(implementation, flavor),
        spyOn: (object, key, access) => mocks.spyOn(object, key, access, flavor),
        isMockFunction: mocks.isMock, mocked: (item) => item,
        restoreAllMocks: does(() => mocks.restoreAll(false)), clearAllMocks: does(mocks.clearAll), resetAllMocks: does(mocks.resetAll),
        mock: does((specifier, factory) => modules().setMock(specifier, factory, { api: 'jest', inPlace: true, hoisted: loading() })),
        doMock: does((specifier, factory) => modules().setMock(specifier, factory, { api: 'jest', inPlace: true })),
        unmock: does((specifier) => modules().unmock(specifier)), dontMock: does((specifier) => modules().unmock(specifier)),
        requireActual: (specifier) => modules().requireActual(specifier), requireMock: (specifier) => modules().requireMock(specifier),
        createMockFromModule: (specifier) => modules().createMockFromModule(specifier), resetModules: does(() => modules().resetModules(false)),
        setTimeout(ms) { state.config.testTimeout = ms; },
        useFakeTimers: does((options) => timers.useFakeTimers(options, flavor)), useRealTimers: does(timers.useRealTimers),
        ...movers(jest, undefined), clearAllTimers: timers.moves.clearAllTimers, getTimerCount: timers.getTimerCount, isFakeTimers: timers.isFakeTimers,
        setTimerTickMode: does(({ mode, delta }) => timers.setTickMode(mode === 'nextAsync' ? 'nextTimerAsync' : mode, delta)),
        setSystemTime: timers.setSystemTime, getRealSystemTime: timers.realTime, now: timers.dateNow,
    });
}

const kConfig = ['testTimeout', 'hookTimeout', 'maxConcurrency', 'clearMocks', 'mockReset', 'restoreMocks', 'unstubEnvs', 'unstubGlobals'];
let changed = new Map();  // what setConfig() replaced
state.atFileEnd(() => { changed = new Map(); });
state.afterPreload(() => { changed = new Map(); });

function makeVi(vitest) {
    const flavor = { vi: true, vitest }, vi = {};
    const does = (fn) => (...args) => { fn(...args); return vi; };
    return Object.assign(vi, {
        fn: (implementation) => mocks.createMock(implementation, flavor),
        spyOn: (object, key, access) => mocks.spyOn(object, key, access, flavor),
        isMockFunction: mocks.isMock, mocked: (item) => item, mockObject: (value, options) => mocks.mockValue(value, flavor, Boolean(options && options.spy)),
        restoreAllMocks: does(() => mocks.restoreAll(true)), clearAllMocks: does(mocks.clearAll), resetAllMocks: does(mocks.resetAll),
        hoisted(factory) {
            if (typeof factory !== 'function') throw new TypeError(`vi.hoisted() expects a function, got ${typeof factory}`);
            return factory();
        },
        mock: (specifier, factory) => modules().setMock(specifier, factory, { api: 'vi', vitest, inPlace: true, hoisted: loading() }),
        doMock(specifier, factory) {
            const undo = () => modules().unmock(specifier);
            return Object.assign(modules().setMock(specifier, factory, { api: 'vi', vitest, inPlace: false }) || {}, { [Symbol.dispose]: undo });
        },
        unmock: (specifier) => modules().unmock(specifier), doUnmock: (specifier) => modules().unmock(specifier),
        importActual: (specifier) => modules().importActual(specifier), importMock: (specifier) => modules().importMock(specifier, vitest),
        resetModules: does(() => modules().resetModules(true)), dynamicImportSettled: () => modules().dynamicImportSettled(),
        useFakeTimers: does((options) => timers.useFakeTimers(options, flavor)), useRealTimers: does(timers.useRealTimers),
        ...movers(vi, vi), getTimerCount: timers.getTimerCount, isFakeTimers: timers.isFakeTimers,
        setTimerTickMode: does(timers.setTickMode), setSystemTime: does(timers.setSystemTime), getMockedSystemTime: timers.mockedTime, getRealSystemTime: timers.realTime,
        stubEnv: does(mocks.stubEnv), unstubAllEnvs: does(mocks.unstubEnvs), stubGlobal: does(mocks.stubGlobal), unstubAllGlobals: does(mocks.unstubGlobals),
        setConfig(config) {
            for (const k of kConfig) if (Object.hasOwn(config, k)) {
                if (!changed.has(k)) changed.set(k, state.config[k]);
                state.config[k] = config[k];
            }
        },
        resetConfig() { for (const [k, v] of changed) state.config[k] = v; changed.clear(); },
        waitFor: (callback, options) => mocks.waitFor(callback, options, false), waitUntil: (callback, options) => mocks.waitFor(callback, options, true),
    });
}

/// Type checks only: any property of it, and any call, gives itself.
const typeChecks = new Proxy(() => {}, { get: (t, key) => (key === 'then' ? undefined : typeChecks), apply: () => typeChecks });
const expectTypeOf = () => typeChecks;

module.exports = { makeJest, makeVi, expectTypeOf };
