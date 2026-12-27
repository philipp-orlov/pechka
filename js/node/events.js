// node:events: EventEmitter, once, on, and the helpers around them.
'use strict';

const kCapture = Symbol('kCapture');
const kRejection = Symbol.for('nodejs.rejection');
const errorMonitor = Symbol('events.errorMonitor');
let defaultMaxListeners = 10;

function checkListener(listener) {
    if (typeof listener !== 'function') {
        const e = new TypeError(`The "listener" argument must be of type function. Received ${listener === null ? 'null' : typeof listener}`);
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
}

function EventEmitter(opts) {
    EventEmitter.init.call(this, opts);
}

EventEmitter.prototype._events = undefined;
EventEmitter.prototype._eventsCount = 0;
EventEmitter.prototype._maxListeners = undefined;

EventEmitter.init = function init(opts) {
    if (this._events === undefined || this._events === Object.getPrototypeOf(this)._events) {
        this._events = Object.create(null);
        this._eventsCount = 0;
    }
    this._maxListeners = this._maxListeners || undefined;
    if (opts && opts.captureRejections) this[kCapture] = true;
};

Object.defineProperty(EventEmitter, 'defaultMaxListeners', {
    enumerable: true,
    get() { return defaultMaxListeners; },
    set(n) { defaultMaxListeners = n; },
});

EventEmitter.prototype.setMaxListeners = function setMaxListeners(n) {
    this._maxListeners = n;
    return this;
};
EventEmitter.prototype.getMaxListeners = function getMaxListeners() {
    return this._maxListeners === undefined ? defaultMaxListeners : this._maxListeners;
};

// (The arguments are only ever passed on: the engine then makes no array of them.)
EventEmitter.prototype.emit = function emit(type, ...args) {
    const events = this._events;
    if (type === 'error' && events !== undefined && events[errorMonitor] !== undefined)
        this.emit(errorMonitor, ...args);
    const handler = events === undefined ? undefined : events[type];
    if (handler === undefined) {
        if (type === 'error') throw unhandled(...args);
        return false;
    }
    if (typeof handler === 'function') {
        const r = handler.apply(this, args);
        if (r !== undefined && r !== null && this[kCapture]) addCatch(this, r, type, ...args);
    } else {
        const listeners = handler.slice();
        for (let i = 0; i < listeners.length; ++i) {
            const r = listeners[i].apply(this, args);
            if (r !== undefined && r !== null && this[kCapture]) addCatch(this, r, type, ...args);
        }
    }
    return true;
};

/// What an 'error' event with nobody to hear it throws.
function unhandled(er) {
    if (er instanceof Error) return er;
    const err = new Error('Unhandled error.' + (er === undefined ? '' : ` (${er})`));
    Error.captureStackTrace(err, unhandled);
    err.code = 'ERR_UNHANDLED_ERROR';
    err.context = er;
    return err;
}

/// emitter.emit(type), emit(type, a) and emit(type, a, b) for the modules of node, with no array of arguments: most of
/// their events have no listener, or one. (Not for 'error'.)
internal.emit0 = function emit0(emitter, type) {
    if (emitter.emit !== EventEmitter.prototype.emit || emitter[kCapture]) return emitter.emit(type);
    const events = emitter._events, handler = events === undefined ? undefined : events[type];
    if (handler === undefined) return false;
    if (typeof handler === 'function') { handler.call(emitter); return true; }
    const listeners = handler.slice();
    for (let i = 0; i < listeners.length; ++i) listeners[i].call(emitter);
    return true;
};
internal.emit1 = function emit1(emitter, type, a) {
    if (emitter.emit !== EventEmitter.prototype.emit || emitter[kCapture]) return emitter.emit(type, a);
    const events = emitter._events, handler = events === undefined ? undefined : events[type];
    if (handler === undefined) return false;
    if (typeof handler === 'function') { handler.call(emitter, a); return true; }
    const listeners = handler.slice();
    for (let i = 0; i < listeners.length; ++i) listeners[i].call(emitter, a);
    return true;
};
internal.emit2 = function emit2(emitter, type, a, b) {
    if (emitter.emit !== EventEmitter.prototype.emit || emitter[kCapture]) return emitter.emit(type, a, b);
    const events = emitter._events, handler = events === undefined ? undefined : events[type];
    if (handler === undefined) return false;
    if (typeof handler === 'function') { handler.call(emitter, a, b); return true; }
    const listeners = handler.slice();
    for (let i = 0; i < listeners.length; ++i) listeners[i].call(emitter, a, b);
    return true;
};

function addCatch(that, promise, type, ...args) {
    if (typeof promise.then !== 'function') return;
    promise.then(undefined, (err) => {
        process.nextTick(() => {
            if (typeof that[kRejection] === 'function') that[kRejection](err, type, ...args);
            else that.emit('error', err);
        });
    });
}

function addListener(target, type, listener, prepend) {
    checkListener(listener);
    let events = target._events;
    if (events === undefined) {
        events = target._events = Object.create(null);
        target._eventsCount = 0;
    } else if (events.newListener !== undefined) {
        target.emit('newListener', type, listener.listener ? listener.listener : listener);
        events = target._events;
    }
    const existing = events[type];
    if (existing === undefined) {
        events[type] = listener;
        ++target._eventsCount;
    } else if (typeof existing === 'function') {
        events[type] = prepend ? [listener, existing] : [existing, listener];
    } else if (prepend) {
        existing.unshift(listener);
    } else {
        existing.push(listener);
    }
    const list = events[type];
    const max = target.getMaxListeners ? target.getMaxListeners() : defaultMaxListeners;
    if (typeof list !== 'function' && max > 0 && list.length > max && !list.warned) {
        list.warned = true;
        process.emitWarning(`Possible EventEmitter memory leak detected. ${list.length} ${String(type)} listeners added to ${target.constructor ? target.constructor.name : 'EventEmitter'}. MaxListeners is ${max}. Use emitter.setMaxListeners() to increase limit`, 'MaxListenersExceededWarning');
    }
    return target;
}

EventEmitter.prototype.addListener = function addListener_(type, listener) { return addListener(this, type, listener, false); };
EventEmitter.prototype.on = EventEmitter.prototype.addListener;
EventEmitter.prototype.prependListener = function prependListener(type, listener) { return addListener(this, type, listener, true); };

function onceWrapper() {
    if (!this.fired) {
        this.target.removeListener(this.type, this.wrapFn);
        this.fired = true;
        return this.listener.apply(this.target, arguments);
    }
}
function onceWrap(target, type, listener) {
    const state = { fired: false, wrapFn: undefined, target, type, listener };
    const wrapped = onceWrapper.bind(state);
    wrapped.listener = listener;
    state.wrapFn = wrapped;
    return wrapped;
}
EventEmitter.prototype.once = function once(type, listener) {
    checkListener(listener);
    this.on(type, onceWrap(this, type, listener));
    return this;
};
EventEmitter.prototype.prependOnceListener = function prependOnceListener(type, listener) {
    checkListener(listener);
    this.prependListener(type, onceWrap(this, type, listener));
    return this;
};

EventEmitter.prototype.removeListener = function removeListener(type, listener) {
    checkListener(listener);
    const events = this._events;
    if (events === undefined) return this;
    const list = events[type];
    if (list === undefined) return this;
    if (list === listener || list.listener === listener) {
        if (--this._eventsCount === 0) this._events = Object.create(null);
        else delete events[type];
        if (events.removeListener) this.emit('removeListener', type, list.listener || listener);
    } else if (typeof list !== 'function') {
        let position = -1;
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i] === listener || list[i].listener === listener) {
                position = i;
                break;
            }
        }
        if (position < 0) return this;
        if (position === 0) list.shift();
        else list.splice(position, 1);
        if (list.length === 1) events[type] = list[0];
        if (events.removeListener !== undefined) this.emit('removeListener', type, listener);
    }
    return this;
};
EventEmitter.prototype.off = EventEmitter.prototype.removeListener;

EventEmitter.prototype.removeAllListeners = function removeAllListeners(type) {
    const events = this._events;
    if (events === undefined) return this;
    if (events.removeListener === undefined) {
        if (arguments.length === 0) {
            this._events = Object.create(null);
            this._eventsCount = 0;
        } else if (events[type] !== undefined) {
            if (--this._eventsCount === 0) this._events = Object.create(null);
            else delete events[type];
        }
        return this;
    }
    if (arguments.length === 0) {
        for (const key of Reflect.ownKeys(events)) {
            if (key === 'removeListener') continue;
            this.removeAllListeners(key);
        }
        this.removeAllListeners('removeListener');
        this._events = Object.create(null);
        this._eventsCount = 0;
        return this;
    }
    const listeners = events[type];
    if (typeof listeners === 'function') {
        this.removeListener(type, listeners);
    } else if (listeners !== undefined) {
        for (let i = listeners.length - 1; i >= 0; i--) this.removeListener(type, listeners[i]);
    }
    return this;
};

function listenersOf(target, type, unwrap) {
    const events = target._events;
    if (events === undefined) return [];
    const l = events[type];
    if (l === undefined) return [];
    if (typeof l === 'function') return unwrap ? [l.listener || l] : [l];
    return unwrap ? l.map((x) => x.listener || x) : l.slice();
}
EventEmitter.prototype.listeners = function listeners(type) { return listenersOf(this, type, true); };
EventEmitter.prototype.rawListeners = function rawListeners(type) { return listenersOf(this, type, false); };
EventEmitter.prototype.listenerCount = function listenerCount(type, listener) {
    const events = this._events;
    if (events === undefined) return 0;
    const l = events[type];
    if (l === undefined) return 0;
    if (typeof l === 'function') return listener === undefined || l === listener || l.listener === listener ? 1 : 0;
    if (listener === undefined) return l.length;
    return l.filter((x) => x === listener || x.listener === listener).length;
};
EventEmitter.listenerCount = (emitter, type) => emitter.listenerCount(type);
EventEmitter.prototype.eventNames = function eventNames() {
    return this._eventsCount > 0 ? Reflect.ownKeys(this._events) : [];
};

// ---- helpers ----
function once(emitter, name, options = {}) {
    const signal = options.signal;
    if (signal && signal.aborted) return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
        if (typeof emitter.addEventListener === 'function' && typeof emitter.on !== 'function') {
            const listener = (...args) => { cleanup(); resolve(args); };
            const cleanup = () => {
                emitter.removeEventListener(name, listener);
                if (signal) signal.removeEventListener('abort', onAbort);
            };
            const onAbort = () => { cleanup(); reject(abortError(signal)); };
            emitter.addEventListener(name, listener, { once: true });
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            return;
        }
        const resolver = (...args) => {
            if (name !== 'error') emitter.removeListener('error', errorListener);
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve(args);
        };
        const errorListener = (err) => {
            emitter.removeListener(name, resolver);
            if (signal) signal.removeEventListener('abort', onAbort);
            reject(err);
        };
        const onAbort = () => {
            emitter.removeListener(name, resolver);
            emitter.removeListener('error', errorListener);
            reject(abortError(signal));
        };
        emitter.once(name, resolver);
        if (name !== 'error') emitter.once('error', errorListener);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
}

function abortError(signal) {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    e.code = 'ABORT_ERR';
    if (signal && signal.reason !== undefined) e.cause = signal.reason;
    return e;
}

function on(emitter, event, options = {}) {
    const signal = options.signal;
    const queue = [];
    const waiting = [];
    let error = null;
    let finished = false;
    const handler = (...args) => {
        const w = waiting.shift();
        if (w) w.resolve({ value: args, done: false });
        else queue.push(args);
    };
    const errorHandler = (err) => {
        finished = true;
        const w = waiting.shift();
        if (w) w.reject(err);
        else error = err;
        iterator.return();
    };
    const close = options.close || [];
    const closeHandler = () => iterator.return();
    emitter.on(event, handler);
    if (event !== 'error') emitter.on('error', errorHandler);
    for (const c of close) emitter.on(c, closeHandler);
    const onAbort = () => errorHandler(abortError(signal));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const iterator = {
        next() {
            if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
            if (error) {
                const p = Promise.reject(error);
                error = null;
                return p;
            }
            if (finished) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
        },
        return() {
            emitter.removeListener(event, handler);
            emitter.removeListener('error', errorHandler);
            for (const c of close) emitter.removeListener(c, closeHandler);
            if (signal) signal.removeEventListener('abort', onAbort);
            finished = true;
            for (const w of waiting.splice(0)) w.resolve({ value: undefined, done: true });
            return Promise.resolve({ value: undefined, done: true });
        },
        throw(err) {
            error = err;
            emitter.removeListener(event, handler);
            emitter.removeListener('error', errorHandler);
            return Promise.reject(err);
        },
        [Symbol.asyncIterator]() { return this; },
    };
    if (signal && signal.aborted) onAbort();
    return iterator;
}

function getEventListeners(target, type) {
    if (typeof target.listeners === 'function') return target.listeners(type);
    if (typeof target._getListeners === 'function') return target._getListeners(type);
    return [];
}
const kMaxEventTargetListeners = Symbol('events.maxEventTargetListeners');
const kMaxEventTargetListenersWarned = Symbol('events.maxEventTargetListenersWarned');
function setMaxListeners(n = defaultMaxListeners, ...targets) {
    if (targets.length === 0) defaultMaxListeners = n;
    for (const t of targets) {
        if (typeof t.setMaxListeners === 'function') t.setMaxListeners(n);
        else if (t instanceof EventTarget) t[kMaxEventTargetListeners] = n;
    }
}
function getMaxListeners(emitterOrTarget) {
    if (typeof emitterOrTarget?.getMaxListeners === 'function') return emitterOrTarget.getMaxListeners();
    if (emitterOrTarget instanceof EventTarget) return emitterOrTarget[kMaxEventTargetListeners] ?? defaultMaxListeners;
    throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('emitter', ['EventEmitter', 'EventTarget'], emitterOrTarget);
}
function listenerCount(emitter, type) { return emitter.listenerCount(type); }

/// An emitter whose listeners run in the async context it was made in.
class EventEmitterAsyncResource extends EventEmitter {
    #resource;
    constructor(options) {
        super(options);
        if (typeof options === 'string') options = { name: options };
        const { AsyncResource } = require('node/async_hooks');
        this.#resource = new AsyncResource((options && options.name) || new.target.name, options);
    }
    emit(event, ...args) { return this.#resource.runInAsyncScope(super.emit, this, event, ...args); }
    emitDestroy() { this.#resource.emitDestroy(); }
    get asyncId() { return this.#resource.asyncId(); }
    get triggerAsyncId() { return this.#resource.triggerAsyncId(); }
    get asyncResource() { return this.#resource; }
}

EventEmitter.EventEmitter = EventEmitter;
EventEmitter.EventEmitterAsyncResource = EventEmitterAsyncResource;
EventEmitter.once = once;
EventEmitter.on = on;
EventEmitter.getEventListeners = getEventListeners;
EventEmitter.setMaxListeners = setMaxListeners;
EventEmitter.getMaxListeners = getMaxListeners;
Object.defineProperty(EventEmitter, 'kMaxEventTargetListeners', { value: kMaxEventTargetListeners });
Object.defineProperty(EventEmitter, 'kMaxEventTargetListenersWarned', { value: kMaxEventTargetListenersWarned });
EventEmitter.listenerCount = listenerCount;
EventEmitter.errorMonitor = errorMonitor;
EventEmitter.captureRejectionSymbol = kRejection;
Object.defineProperty(EventEmitter, 'captureRejections', {
    get() { return !!EventEmitter.prototype[kCapture]; },
    set(v) { EventEmitter.prototype[kCapture] = !!v; },
    enumerable: true,
});
EventEmitter.addAbortListener = function addAbortListener(signal, listener) {
    if (signal.aborted) queueMicrotask(() => listener());
    else signal.addEventListener('abort', listener, { once: true });
    return { [Symbol.dispose]() { signal.removeEventListener('abort', listener); } };
};
EventEmitter.usingDomains = false;

module.exports = EventEmitter;
