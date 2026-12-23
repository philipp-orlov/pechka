// node:diagnostics_channel as Bun 1.5 makes it.
'use strict';

const { codes } = require('internal/errors');

const channels = new Map();
const kEvents = ['start', 'end', 'asyncStart', 'asyncEnd', 'error'];

function uncaught(e) { process.nextTick(() => { throw e; }); }
function needFunction(fn, name) {
    if (typeof fn !== 'function') throw codes.ERR_INVALID_ARG_TYPE(name, 'function', fn);
}
/// Writes the outcome on the context, which can be any value.
function note(context, key, value) {
    if (context === null || (typeof context !== 'object' && typeof context !== 'function')) return;
    try { context[key] = value; } catch {}
}

const kNoScope = { [Symbol.dispose]() {} };
/// Runs each of the calls, then throws what they threw.
function runAll(calls) {
    const errors = [];
    for (const call of calls) {
        try { call(); } catch (e) { errors.push(e); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors);
}
/// Runs fn in the scope and leaves the scope.
function runInScope(scope, fn, thisArg, args) {
    let result;
    runAll([() => { result = Reflect.apply(fn, thisArg, args); }, () => scope[Symbol.dispose]()]);
    return result;
}
/// Enters a store. One with no withScope() gets back the value that it had.
function enter(store, value) {
    if (typeof store.withScope === 'function') return store.withScope(value);
    const before = store.getStore();
    store.enterWith(value);
    return { [Symbol.dispose]: () => store.enterWith(before) };
}

class Channel {
    constructor(name) { this.name = name; this._subscribers = []; this._stores = new Map(); }
    get hasSubscribers() { return this._subscribers.length > 0 || this._stores.size > 0; }
    // (The list is replaced, not changed: publish() may be going through it.)
    subscribe(fn) {
        needFunction(fn, 'subscription');
        this._subscribers = [...this._subscribers, fn];
    }
    unsubscribe(fn) {
        const i = this._subscribers.indexOf(fn);
        if (i < 0) return false;
        this._subscribers = this._subscribers.filter((_, at) => at !== i);
        return true;
    }
    publish(message) {
        for (const fn of this._subscribers) {
            try { fn(message, this.name); } catch (e) { uncaught(e); }
        }
    }
    bindStore(store, transform) { this._stores.set(store, transform); }
    unbindStore(store) { return this._stores.delete(store); }
    /// Enters the stores and publishes the data; the object it returns leaves the stores.
    withStoreScope(data) {
        if (!this.hasSubscribers) return kNoScope;
        let scopes = [];
        const leave = () => {
            const entered = scopes;
            scopes = [];
            runAll(entered.reverse().map((scope) => () => scope[Symbol.dispose]()));
        };
        try {
            for (const [store, transform] of this._stores) {
                let value = data;
                if (transform !== undefined) {
                    try { value = transform(data); } catch (e) { uncaught(e); continue; }
                }
                scopes.push(enter(store, value));
            }
            this.publish(data);
        } catch (e) {
            runAll([() => { throw e; }, leave]);
        }
        return { [Symbol.dispose]: leave };
    }
    runStores(data, fn, thisArg, ...args) { return runInScope(this.withStoreScope(data), fn, thisArg, args); }
}

function channel(name) {
    let c = channels.get(name);
    if (c !== undefined) return c;
    if (typeof name !== 'string' && typeof name !== 'symbol') throw codes.ERR_INVALID_ARG_TYPE('channel', ['string', 'symbol'], name);
    channels.set(name, (c = new Channel(name)));
    return c;
}

/// Puts the channels of a name, or those of an object, on the target.
function takeChannels(target, nameOrChannels, events) {
    if (typeof nameOrChannels === 'string') {
        for (const event of events) target[event] = channel('tracing:' + nameOrChannels + ':' + event);
        return;
    }
    if (nameOrChannels === null || typeof nameOrChannels !== 'object') throw codes.ERR_INVALID_ARG_TYPE('nameOrChannels', ['string', 'object'], nameOrChannels);
    for (const event of events) {
        const c = nameOrChannels[event];
        if (!(c instanceof Channel)) throw codes.ERR_INVALID_ARG_TYPE('nameOrChannels.' + event, 'Channel', c);
        target[event] = c;
    }
}
const someSubscribers = (target, events) => events.some((event) => target[event].hasSubscribers);
function subscribeAll(target, events, handlers) {
    for (const event of events) if (handlers[event]) target[event].subscribe(handlers[event]);
}
function unsubscribeAll(target, events, handlers) {
    let done = true;
    for (const event of events) if (handlers[event] && !target[event].unsubscribe(handlers[event])) done = false;
    return done;
}

const kBounds = ['start', 'end'];
class BoundedChannel {
    constructor(nameOrChannels) { takeChannels(this, nameOrChannels, kBounds); }
    get hasSubscribers() { return someSubscribers(this, kBounds); }
    subscribe(handlers) { subscribeAll(this, kBounds, handlers); }
    unsubscribe(handlers) { return unsubscribeAll(this, kBounds, handlers); }
    /// Publishes start, and end when the object it returns is disposed of. The stores of start are entered between them.
    withScope(context = {}) {
        if (!this.hasSubscribers) return kNoScope;
        const scope = this.start.withStoreScope(context);
        let ended = false;
        return {
            [Symbol.dispose]: () => {
                if (ended) return;
                ended = true;
                runAll([() => this.end.publish(context), () => scope[Symbol.dispose]()]);
            },
        };
    }
    run(context, fn, thisArg, ...args) { return runInScope(this.withScope(context), fn, thisArg, args); }
}

class TracingChannel {
    constructor(nameOrChannels) { takeChannels(this, nameOrChannels, kEvents); }
    get hasSubscribers() { return someSubscribers(this, kEvents); }
    subscribe(handlers) { subscribeAll(this, kEvents, handlers); }
    unsubscribe(handlers) { return unsubscribeAll(this, kEvents, handlers); }
    _fail(context, error) {
        note(context, 'error', error);
        this.error.publish(context);
    }
    /// Calls fn between start and end.
    _call(context, fn, thisArg, args = []) {
        return new BoundedChannel(this).run(context, () => {
            try {
                return Reflect.apply(fn, thisArg, args);
            } catch (e) {
                this._fail(context, e);
                throw e;
            }
        });
    }
    traceSync(fn, context = {}, thisArg, ...args) {
        if (!this.hasSubscribers) return Reflect.apply(fn, thisArg, args);
        return this._call(context, () => {
            const result = Reflect.apply(fn, thisArg, args);
            note(context, 'result', result);
            return result;
        });
    }
    tracePromise(fn, context = {}, thisArg, ...args) {
        if (!this.hasSubscribers) return Reflect.apply(fn, thisArg, args);
        let settled = false;
        const settle = (failed, value) => {
            if (settled) return;
            settled = true;
            if (failed) this._fail(context, value);
            else note(context, 'result', value);
            this.asyncStart.publish(context);
            this.asyncEnd.publish(context);
        };
        return this._call(context, () => {
            const result = Reflect.apply(fn, thisArg, args);
            if (result instanceof Promise) {
                native.watchPromise(result, (value) => settle(false, value), (e) => settle(true, e));
                return result;
            }
            const then = result === null || (typeof result !== 'object' && typeof result !== 'function') ? undefined : result.then;
            if (typeof then !== 'function') {
                note(context, 'result', result);
                return result;
            }
            try { Reflect.apply(then, result, [(value) => settle(false, value), (e) => settle(true, e)]); } catch (e) { settle(true, e); }
            return result;
        });
    }
    traceCallback(fn, position = -1, context = {}, thisArg, ...args) {
        if (!this.hasSubscribers) return Reflect.apply(fn, thisArg, args);
        const callback = args.at(position), tracing = this;
        needFunction(callback, 'callback');
        args.splice(position, 1, function (...results) {
            if (results[0]) tracing._fail(context, results[0]);
            else note(context, 'result', results[1]);
            const scope = tracing.asyncStart.withStoreScope(context);
            let out;
            runAll([() => { out = Reflect.apply(callback, this, results); }, () => tracing.asyncEnd.publish(context), () => scope[Symbol.dispose]()]);
            return out;
        });
        return this._call(context, fn, thisArg, args);
    }
}

module.exports = {
    channel, Channel, hasSubscribers: (name) => channels.has(name) && channels.get(name).hasSubscribers,
    subscribe: (name, fn) => channel(name).subscribe(fn), unsubscribe: (name, fn) => channel(name).unsubscribe(fn),
    tracingChannel: (nameOrChannels) => new TracingChannel(nameOrChannels),
    boundedChannel: (nameOrChannels) => new BoundedChannel(nameOrChannels),
};
require('internal/diagnostics').api = module.exports;
