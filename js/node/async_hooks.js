// node:async_hooks: AsyncLocalStorage and AsyncResource on the engine's async context (internal/async_context.js),
// which follows promise jobs, timers, immediates and nextTicks. createHook and the async ids are stand-ins: no hooks run.
'use strict';

const context = require('internal/async_context');

const empty = Object.freeze(new Map());
const storesNow = () => context.get() || empty;

function withStore(map, key, value) {
    const next = new Map(map);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    return next.size ? next : undefined;
}

function runIn(snapshot, fn, thisArg, args) {
    const around = context.enter(snapshot);
    try {
        return Reflect.apply(fn, thisArg, args);
    } finally {
        context.set(around);
    }
}

class AsyncLocalStorage {
    constructor() {
        context.used = true;
        this._enabled = true;
    }
    static bind(fn) { return AsyncResource.bind(fn); }
    static snapshot() {
        context.used = true;
        const snapshot = context.get();
        return (fn, ...args) => runIn(snapshot, fn, undefined, args);
    }
    getStore() {
        if (!this._enabled) return undefined;
        const m = context.get();
        return m === undefined ? undefined : m.get(this);
    }
    run(store, callback, ...args) {
        this._enabled = true;
        return runIn(withStore(storesNow(), this, store === undefined ? null : store), callback, undefined, args);
    }
    exit(callback, ...args) {
        return runIn(withStore(storesNow(), this, undefined), callback, undefined, args);
    }
    enterWith(store) {
        this._enabled = true;
        context.set(withStore(storesNow(), this, store === undefined ? null : store));
    }
    /// Enters the store until the object it returns is disposed of.
    withScope(store) {
        const m = context.get(), before = this._enabled && m !== undefined ? m.get(this) : undefined;
        this.enterWith(store);
        let entered = true;
        return {
            [Symbol.dispose]: () => {
                if (entered) context.set(withStore(storesNow(), this, before));
                entered = false;
            },
        };
    }
    disable() {
        this._enabled = false;
        const m = context.get();
        if (m !== undefined && m.has(this)) context.set(withStore(m, this, undefined));
    }
}

let nextAsyncId = 2;
class AsyncResource {
    constructor(type, options) {
        context.used = true;
        this._type = type;
        this._context = context.get();
        this._asyncId = nextAsyncId++;
        this._triggerAsyncId = (options && typeof options === 'object' && options.triggerAsyncId) || 1;
    }
    static bind(fn, type, thisArg) {
        const r = new AsyncResource(type || 'bound-anonymous-fn');
        return r.bind(fn, thisArg);
    }
    bind(fn, thisArg) {
        const self = this;
        const bound = thisArg === undefined
            ? function (...args) { return self.runInAsyncScope(fn, this, ...args); }
            : (...args) => self.runInAsyncScope(fn, thisArg, ...args);
        Object.defineProperty(bound, 'length', { value: fn.length });
        bound.asyncResource = this;
        return bound;
    }
    runInAsyncScope(fn, thisArg, ...args) { return runIn(this._context, fn, thisArg, args); }
    emitDestroy() { return this; }
    asyncId() { return this._asyncId; }
    triggerAsyncId() { return this._triggerAsyncId; }
}

const hook = { enable() { return this; }, disable() { return this; } };

module.exports = {
    AsyncLocalStorage,
    AsyncResource,
    createHook: () => hook,
    executionAsyncId: () => 1,
    triggerAsyncId: () => 0,
    executionAsyncResource: () => ({}),
    asyncWrapProviders: Object.freeze({ NONE: 0, PROMISE: 1, TIMERWRAP: 2, TICKOBJECT: 3, IMMEDIATE: 4 }),
};
