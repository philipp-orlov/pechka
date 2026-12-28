// Event, EventTarget, CustomEvent, AbortController, AbortSignal and DOMException, as the DOM standard defines them.
'use strict';

const kNames = {
    IndexSizeError: 1, HierarchyRequestError: 3, WrongDocumentError: 4, InvalidCharacterError: 5, NoModificationAllowedError: 7,
    NotFoundError: 8, NotSupportedError: 9, InvalidStateError: 11, SyntaxError: 12, InvalidModificationError: 13,
    NamespaceError: 14, InvalidAccessError: 15, TypeMismatchError: 17, SecurityError: 18, NetworkError: 19, AbortError: 20,
    URLMismatchError: 21, QuotaExceededError: 22, TimeoutError: 23, InvalidNodeTypeError: 24, DataCloneError: 25,
};

class DOMException extends Error {
    constructor(message = '', options = 'Error') {
        super(String(message));
        let name = options;
        if (options !== null && typeof options === 'object') {
            name = options.name === undefined ? 'Error' : options.name;
            if ('cause' in options) Object.defineProperty(this, 'cause', { value: options.cause, writable: true, configurable: true });
        }
        Object.defineProperty(this, '_name', { value: String(name), writable: true, configurable: true });
    }
    get name() { return this._name; }
    get code() { return kNames[this._name] || 0; }
    get [Symbol.toStringTag]() { return 'DOMException'; }
}
for (const [n, c] of Object.entries(kNames)) {
    const key = n.replace(/Error$/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase() + '_ERR';
    Object.defineProperty(DOMException, key, { value: c, enumerable: true });
    Object.defineProperty(DOMException.prototype, key, { value: c, enumerable: true });
}

class Event {
    constructor(type, init = {}) {
        if (arguments.length === 0) throw new TypeError('The "type" argument must be specified');
        this._type = typeof type === 'string' ? type : String(type);
        this._bubbles = !!(init && init.bubbles);
        this._cancelable = !!(init && init.cancelable);
        this._composed = !!(init && init.composed);
        this._target = null;
        this._currentTarget = null;
        this._timeStamp = native.now();
        this._canceled = false;
        this._stop = false;
        this._stopNow = false;
        this._dispatching = false;
        this._passive = false;
        this._isTrusted = false;
    }
    get type() { return this._type; }
    get target() { return this._target; }
    get srcElement() { return this._target; }
    get currentTarget() { return this._currentTarget; }
    get bubbles() { return this._bubbles; }
    get cancelable() { return this._cancelable; }
    get composed() { return this._composed; }
    get defaultPrevented() { return this._cancelable && this._canceled; }
    get returnValue() { return !this.defaultPrevented; }
    get timeStamp() { return this._timeStamp; }
    get isTrusted() { return this._isTrusted; }
    get eventPhase() { return this._dispatching ? 2 : 0; }
    get cancelBubble() { return this._stop; }
    set cancelBubble(v) { if (v) this._stop = true; }
    composedPath() { return this._dispatching ? [this._currentTarget] : []; }
    preventDefault() { if (this._cancelable && !this._passive) this._canceled = true; }
    stopPropagation() { this._stop = true; }
    stopImmediatePropagation() { this._stop = true; this._stopNow = true; }
    get [Symbol.toStringTag]() { return 'Event'; }
}
Event.NONE = 0; Event.CAPTURING_PHASE = 1; Event.AT_TARGET = 2; Event.BUBBLING_PHASE = 3;

class CustomEvent extends Event {
    constructor(type, init = {}) {
        super(type, init);
        this._detail = init && init.detail !== undefined ? init.detail : null;
    }
    get detail() { return this._detail; }
    get [Symbol.toStringTag]() { return 'CustomEvent'; }
}

const kListeners = Symbol('listeners');

class EventTarget {
    constructor() { this[kListeners] = new Map(); }
    addEventListener(type, listener, options) {
        if (listener === null || listener === undefined) return;
        if (!this[kListeners]) this[kListeners] = new Map();
        const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
        const once = !!(options && typeof options === 'object' && options.once);
        const passive = !!(options && typeof options === 'object' && options.passive);
        const signal = options && typeof options === 'object' ? options.signal : undefined;
        if (signal && signal.aborted) return;
        type = String(type);
        let list = this[kListeners].get(type);
        if (!list) this[kListeners].set(type, (list = []));
        for (const l of list) if (l.listener === listener && l.capture === capture) return;
        const record = { listener, capture, once, passive, removed: false };
        list.push(record);
        if (signal) signal.addEventListener('abort', () => this.removeEventListener(type, listener, { capture }), { once: true });
    }
    removeEventListener(type, listener, options) {
        const map = this[kListeners];
        if (!map) return;
        const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
        const list = map.get(String(type));
        if (!list) return;
        const i = list.findIndex((l) => l.listener === listener && l.capture === capture);
        if (i >= 0) {
            list[i].removed = true;
            list.splice(i, 1);
            if (list.length === 0) map.delete(String(type));
        }
    }
    dispatchEvent(event) {
        if (!(event instanceof Event)) throw new TypeError('The "event" argument must be an instance of Event');
        if (event._dispatching) throw new DOMException('The event is already being dispatched', 'InvalidStateError');
        event._target = this;
        event._currentTarget = this;
        event._dispatching = true;
        const map = this[kListeners];
        const list = map && map.get(event._type);
        if (list) {
            // A copy, so that listeners added meanwhile wait for the next event; none needed for one listener.
            const count = list.length, records = count === 1 ? list : list.slice();
            for (let i = 0; i < count; i++) {
                const record = records[i];
                if (record.removed) continue;
                if (record.once) this.removeEventListener(event.type, record.listener, { capture: record.capture });
                event._passive = record.passive;
                try {
                    const l = record.listener;
                    if (typeof l === 'function') l.call(this, event);
                    else if (l && typeof l.handleEvent === 'function') l.handleEvent(event);
                } catch (e) {
                    reportListenerError(e);
                }
                event._passive = false;
                if (event._stopNow) break;
            }
        }
        event._dispatching = false;
        event._currentTarget = null;
        return !(event._cancelable && event._canceled);
    }
    _getListeners(type) {
        const list = this[kListeners] && this[kListeners].get(type);
        return list ? list.map((l) => l.listener) : [];
    }
    get [Symbol.toStringTag]() { return 'EventTarget'; }
}

function reportListenerError(e) {
    process.nextTick(() => { throw e; });
}

// ---- AbortController and AbortSignal ----
class AbortSignal extends EventTarget {
    constructor(key) {
        if (key !== kCreate) throw new TypeError('Illegal constructor');
        super();
        this._aborted = false;
        this._reason = undefined;
        this.onabort = null;
    }
    get aborted() { return this._aborted; }
    get reason() { return this._reason; }
    throwIfAborted() { if (this._aborted) throw this._reason; }
    static abort(reason) {
        const s = new AbortSignal(kCreate);
        s._aborted = true;
        s._reason = reason === undefined ? new DOMException('This operation was aborted', 'AbortError') : reason;
        return s;
    }
    static timeout(ms) {
        const s = new AbortSignal(kCreate);
        const timers = internal.fakeTimers && internal.fakeTimers.abort ? internal.fakeTimers : { setTimeout };
        const t = timers.setTimeout(() => abortSignal(s, new DOMException('The operation timed out.', 'TimeoutError')), ms);
        t.unref();
        return s;
    }
    static any(signals) {
        const s = new AbortSignal(kCreate);
        for (const other of signals) {
            if (other.aborted) {
                s._aborted = true;
                s._reason = other.reason;
                return s;
            }
        }
        for (const other of signals) other.addEventListener('abort', () => abortSignal(s, other.reason), { once: true });
        return s;
    }
    get [Symbol.toStringTag]() { return 'AbortSignal'; }
}
const kCreate = Symbol('create');

function abortSignal(signal, reason) {
    if (signal._aborted) return;
    signal._aborted = true;
    signal._reason = reason === undefined ? new DOMException('This operation was aborted', 'AbortError') : reason;
    const event = new Event('abort');
    if (typeof signal.onabort === 'function') {
        try { signal.onabort.call(signal, event); } catch (e) { reportListenerError(e); }
    }
    signal.dispatchEvent(event);
}

class AbortController {
    constructor() { this._signal = new AbortSignal(kCreate); }
    get signal() { return this._signal; }
    abort(reason) { abortSignal(this._signal, reason); }
    get [Symbol.toStringTag]() { return 'AbortController'; }
}

module.exports = { Event, EventTarget, CustomEvent, AbortController, AbortSignal, DOMException, abortSignal, kListeners };
