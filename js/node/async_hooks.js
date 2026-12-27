// node:async_hooks: AsyncLocalStorage and AsyncResource on the engine's async context (internal/async_context.js),
// which follows promise jobs, timers, immediates and nextTicks. createHook and the async ids are stand-ins: no hooks run.
'use strict';

const context = require('internal/async_context');

function placeOf(list, storage) {
    if (list !== undefined)
        for (let i = 0; i < list.length; i += 2)
            if (list[i] === storage) return i;
    return -1;
}

function withStore(list, storage, store) {
    if (list === undefined || (list.length === 2 && list[0] === storage)) return [storage, store];
    const next = list.slice(), at = placeOf(list, storage);
    if (at < 0) next.push(storage, store);
    else next[at + 1] = store;
    return next;
}

function withoutStore(list, storage) {
    const at = placeOf(list, storage);
    if (at < 0) return list;
    return list.length === 2 ? undefined : list.toSpliced(at, 2);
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
        const list = context.get(), at = placeOf(list, this);
        return at < 0 ? undefined : list[at + 1];
    }
    run(store, callback, ...args) {
        this._enabled = true;
        const around = context.enter(withStore(context.get(), this, store));
        try {
            return callback(...args);
        } finally {
            context.set(around);
        }
    }
    exit(callback, ...args) {
        return runIn(withoutStore(context.get(), this), callback, undefined, args);
    }
    enterWith(store) {
        this._enabled = true;
        context.set(withStore(context.get(), this, store));
    }
    /// Enters the store until the object it returns is disposed of.
    withScope(store) {
        const had = this._enabled && placeOf(context.get(), this) >= 0, before = this.getStore();
        this.enterWith(store);
        let entered = true;
        return {
            [Symbol.dispose]: () => {
                if (entered) context.set(had ? withStore(context.get(), this, before) : withoutStore(context.get(), this));
                entered = false;
            },
        };
    }
    disable() {
        this._enabled = false;
        context.set(withoutStore(context.get(), this));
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
