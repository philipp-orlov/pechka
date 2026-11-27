// node:diagnostics_channel.
'use strict';

const channels = new Map();

class Channel {
    constructor(name) { this.name = name; this._subscribers = []; this._stores = new Map(); }
    get hasSubscribers() { return this._subscribers.length > 0 || this._stores.size > 0; }
    subscribe(fn) { this._subscribers.push(fn); }
    unsubscribe(fn) {
        const i = this._subscribers.indexOf(fn);
        if (i < 0) return false;
        this._subscribers.splice(i, 1);
        return true;
    }
    publish(message) {
        for (const fn of this._subscribers.slice()) {
            try { fn(message, this.name); } catch (e) { process.nextTick(() => { throw e; }); }
        }
    }
    bindStore(store, transform) { this._stores.set(store, transform); }
    unbindStore(store) { return this._stores.delete(store); }
    runStores(data, fn, thisArg, ...args) {
        this.publish(data);
        return fn.apply(thisArg, args);
    }
}

function channel(name) {
    let c = channels.get(name);
    if (!c) channels.set(name, (c = new Channel(name)));
    return c;
}

class TracingChannel {
    constructor(name) {
        const n = typeof name === 'string' ? name : '';
        this.start = channel(`tracing:${n}:start`);
        this.end = channel(`tracing:${n}:end`);
        this.asyncStart = channel(`tracing:${n}:asyncStart`);
        this.asyncEnd = channel(`tracing:${n}:asyncEnd`);
        this.error = channel(`tracing:${n}:error`);
    }
    get hasSubscribers() { return [this.start, this.end, this.asyncStart, this.asyncEnd, this.error].some((c) => c.hasSubscribers); }
    subscribe(h) { for (const k of ['start', 'end', 'asyncStart', 'asyncEnd', 'error']) if (h[k]) this[k].subscribe(h[k]); }
    unsubscribe(h) { for (const k of ['start', 'end', 'asyncStart', 'asyncEnd', 'error']) if (h[k]) this[k].unsubscribe(h[k]); return true; }
    traceSync(fn, context = {}, thisArg, ...args) {
        this.start.publish(context);
        try {
            const r = fn.apply(thisArg, args);
            context.result = r;
            return r;
        } catch (e) {
            context.error = e;
            this.error.publish(context);
            throw e;
        } finally {
            this.end.publish(context);
        }
    }
    tracePromise(fn, context = {}, thisArg, ...args) {
        this.start.publish(context);
        try {
            return Promise.resolve(fn.apply(thisArg, args)).then((r) => {
                context.result = r;
                this.asyncStart.publish(context);
                this.asyncEnd.publish(context);
                return r;
            }, (e) => {
                context.error = e;
                this.error.publish(context);
                this.asyncStart.publish(context);
                this.asyncEnd.publish(context);
                throw e;
            });
        } finally {
            this.end.publish(context);
        }
    }
    traceCallback(fn, position = -1, context = {}, thisArg, ...args) { return this.traceSync(fn, context, thisArg, ...args); }
}

module.exports = {
    channel, Channel, hasSubscribers: (name) => channels.has(name) && channels.get(name).hasSubscribers,
    subscribe: (name, fn) => channel(name).subscribe(fn), unsubscribe: (name, fn) => channel(name).unsubscribe(fn),
    tracingChannel: (name) => new TracingChannel(name),
};
