// Event, EventTarget, CustomEvent, AbortController, AbortSignal and DOMException, as the DOM standard defines them.
'use strict';

const { codes, makeError } = require('internal/errors');

const missing = () => makeError(TypeError, 'ERR_MISSING_ARGS', 'Not enough arguments');

// ---- DOMException ----
const kNames = {
    IndexSizeError: 1, HierarchyRequestError: 3, WrongDocumentError: 4, InvalidCharacterError: 5, NoModificationAllowedError: 7,
    NotFoundError: 8, NotSupportedError: 9, InvalidStateError: 11, SyntaxError: 12, InvalidModificationError: 13,
    NamespaceError: 14, InvalidAccessError: 15, TypeMismatchError: 17, SecurityError: 18, NetworkError: 19, AbortError: 20,
    URLMismatchError: 21, QuotaExceededError: 22, TimeoutError: 23, InvalidNodeTypeError: 24, DataCloneError: 25,
};
const kCodes = ['INDEX_SIZE', 'DOMSTRING_SIZE', 'HIERARCHY_REQUEST', 'WRONG_DOCUMENT', 'INVALID_CHARACTER', 'NO_DATA_ALLOWED',
    'NO_MODIFICATION_ALLOWED', 'NOT_FOUND', 'NOT_SUPPORTED', 'INUSE_ATTRIBUTE', 'INVALID_STATE', 'SYNTAX', 'INVALID_MODIFICATION',
    'NAMESPACE', 'INVALID_ACCESS', 'VALIDATION', 'TYPE_MISMATCH', 'SECURITY', 'NETWORK', 'ABORT', 'URL_MISMATCH', 'QUOTA_EXCEEDED',
    'TIMEOUT', 'INVALID_NODE_TYPE', 'DATA_CLONE'];

class DOMException extends Error {
    #name;
    constructor(message = '', options = 'Error') {
        super(`${message}`);
        let name = options;
        if (options !== null && typeof options === 'object') {
            name = options.name === undefined ? 'Error' : options.name;
            if ('cause' in options) Object.defineProperty(this, 'cause', { value: options.cause, writable: true, configurable: true });
        }
        this.#name = `${name}`;
    }
    get name() { return this.#name; }
    get code() { return kNames[this.#name] || 0; }
}
kCodes.forEach((name, i) => {
    for (const to of [DOMException, DOMException.prototype]) Object.defineProperty(to, name + '_ERR', { value: i + 1, enumerable: true });
});

// ---- Event ----
// What is known of an event, in one number.
const kBubbles = 1, kCancelable = 2, kComposed = 4, kCanceled = 8, kStop = 16, kStopNow = 32, kDispatching = 64, kPassive = 128, kTrusted = 256;

/// `init`, the second argument of an event's constructor, when it is an object.
function checkedInit(init) {
    if (init === undefined || init === null) return null;
    if (typeof init !== 'object' && typeof init !== 'function') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', init);
    return init;
}

/// The error of an async listener is one that nothing caught.
function watchResult(result) {
    const { then } = result;
    if (typeof then === 'function') then.call(result, undefined, (e) => process.nextTick(() => { throw e; }));
}

let dispatch;  // (target, event, listeners)
let eventOf;   // (value, method): the event itself, checked

class Event {
    #type;
    #flags;
    #target;
    #timeStamp;
    constructor(type, init = undefined) {
        if (arguments.length === 0) throw missing();
        this.#type = typeof type === 'string' ? type : `${type}`;
        init = checkedInit(init);
        this.#flags = init === null ? 0 : (init.bubbles ? kBubbles : 0) | (init.cancelable ? kCancelable : 0) | (init.composed ? kComposed : 0);
        this.#target = null;
        this.#timeStamp = native.now();
    }
    get type() { return this.#type; }
    get target() { return this.#target; }
    get currentTarget() { return this.#flags & kDispatching ? this.#target : null; }
    get eventPhase() { return this.#flags & kDispatching ? 2 : 0; }
    get cancelBubble() { return (this.#flags & kStop) !== 0; }
    set cancelBubble(v) { if (v) this.#flags |= kStop; }
    get bubbles() { return (this.#flags & kBubbles) !== 0; }
    get cancelable() { return (this.#flags & kCancelable) !== 0; }
    get defaultPrevented() { return (this.#flags & kCanceled) !== 0; }
    get composed() { return (this.#flags & kComposed) !== 0; }
    get timeStamp() { return this.#timeStamp; }
    get srcElement() { return this.#target; }
    get returnValue() { return (this.#flags & kCanceled) === 0; }
    set returnValue(v) { if (!v) this.preventDefault(); }
    get isTrusted() { return (this.#flags & kTrusted) !== 0; }
    composedPath() { return this.#flags & kDispatching ? [this.#target] : []; }
    stopPropagation() { this.#flags |= kStop; }
    stopImmediatePropagation() { this.#flags |= kStop | kStopNow; }
    preventDefault() { if ((this.#flags & (kCancelable | kPassive)) === kCancelable) this.#flags |= kCanceled; }
    initEvent(type, bubbles = false, cancelable = false) {
        if (arguments.length === 0) throw missing();
        if (this.#flags & kDispatching) return;
        this.#type = `${type}`;
        this.#flags = (this.#flags & kComposed) | (bubbles ? kBubbles : 0) | (cancelable ? kCancelable : 0);
        this.#target = null;
    }
    static {
        eventOf = (value) => {
            if (value === null || typeof value !== 'object' || !(#flags in value))
                throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', "Argument 1 ('event') to EventTarget.dispatchEvent must be an instance of Event");
            if (value.#flags & kDispatching) throw makeError(Error, 'ERR_EVENT_RECURSION', `The event "${value.#type}" is already being dispatched`);
            return value.#type;
        };
        /// `lists`: the listeners of the event's type, as they stand now; `again()`: the same once the capturing ones have run.
        dispatch = (target, event, list, again, trusted) => {
            event.#target = target;
            event.#flags |= trusted ? kDispatching | kTrusted : kDispatching;
            if (list !== undefined) {
                if (again === undefined) event.#call(target, list, undefined);
                else {
                    event.#call(target, list, true);
                    if ((list = again(event.#type)) !== undefined) event.#call(target, list, false);
                }
            }
            event.#flags &= ~(kDispatching | kStop | kStopNow);
            return (event.#flags & kCanceled) === 0;
        };
    }
    #call(target, list, capture) {
        for (let i = 0; i < list.length; i++) {
            const record = list[i];
            if (this.#flags & kStopNow) break;
            if (record.removed || (capture !== undefined && record.capture !== capture)) continue;
            if (record.once) drop(target, record);
            if (record.passive) this.#flags |= kPassive;
            try {
                const { listener } = record;
                let result;
                if (typeof listener === 'function') {
                    result = listener.call(target, this);
                } else {
                    const { handleEvent } = listener;
                    if (typeof handleEvent !== 'function') throw new TypeError("'handleEvent' property of event listener should be callable");
                    result = handleEvent.call(listener, this);
                }
                if (typeof result === 'object' && result !== null) watchResult(result);
            } catch (e) {
                internal.onUncaughtBeside(e);
            }
            if (record.passive) this.#flags &= ~kPassive;
        }
    }
}
for (const C of [Event, Event.prototype])
    ['NONE', 'CAPTURING_PHASE', 'AT_TARGET', 'BUBBLING_PHASE'].forEach((name, value) => Object.defineProperty(C, name, { value, enumerable: true }));

class CustomEvent extends Event {
    #detail;
    constructor(type, init = undefined) {
        if (arguments.length === 0) throw missing();
        super(type, init);
        this.#detail = init !== undefined && init !== null && init.detail !== undefined ? init.detail : null;
    }
    get detail() { return this.#detail; }
    initCustomEvent(type, bubbles = false, cancelable = false, detail = null) {
        if (arguments.length === 0) throw missing();
        if (this.eventPhase !== 0) return;
        this.initEvent(type, bubbles, cancelable);
        this.#detail = detail;
    }
}

// ---- EventTarget ----
let targetOf;     // (value, method): the target that a method is called on, checked; undefined: the global scope
let add;          // (target, type, listener, options)
let drop;         // (target, record): takes a listener away
let listenersOf;  // (target, type): the listeners, in the order in which they were added
let fire;         // (target, event): dispatches an event of the runtime's own
let watch;        // (target, changed): `changed()` runs when a listener was added or taken away

const isListener = (listener) => typeof listener === 'function' || typeof listener === 'object';

class EventTarget {
    // A type's listeners, in a list that no change touches while an event is dispatched: a new one takes its place.
    #lists = null;
    #dispatching = 0;
    #captures = false;  // whether a capturing listener was ever added
    #changed = undefined;
    addEventListener(type, listener, options = undefined) {
        if (arguments.length < 2) throw missing();
        const target = targetOf(this, 'addEventListener');
        if (target === undefined) return globalThis.addEventListener(type, listener, options);
        add(target, `${type}`, listener, options);
    }
    removeEventListener(type, listener, options = undefined) {
        if (arguments.length < 2) throw missing();
        const target = targetOf(this, 'removeEventListener');
        if (target === undefined) return globalThis.removeEventListener(type, listener, options);
        type = `${type}`;
        if (listener !== undefined && !isListener(listener)) throw notListener('removeEventListener');
        const capture = typeof options === 'object' && options !== null ? !!options.capture : !!options;
        const list = target.#lists === null ? undefined : target.#lists.get(type);
        if (list === undefined) return;
        for (let i = 0; i < list.length; i++) if (list[i].listener === listener && list[i].capture === capture) return drop(target, list[i]);
    }
    dispatchEvent(event) {
        if (arguments.length === 0) throw missing();
        const target = targetOf(this, 'dispatchEvent');
        if (target === undefined) return globalThis.dispatchEvent(event);
        return target.#dispatch(eventOf(event), event, false);
    }
    #dispatch(type, event, trusted) {
        const list = this.#lists === null ? undefined : this.#lists.get(type);
        this.#dispatching++;
        const result = dispatch(this, event, list, this.#captures ? (type) => this.#lists.get(type) : undefined, trusted);
        this.#dispatching--;
        return result;
    }
    static {
        targetOf = (value, method) => {
            if (value === undefined || value === null || value === globalThis) return undefined;
            if (#lists in Object(value)) return value;
            throw makeError(TypeError, 'ERR_INVALID_THIS', `Can only call EventTarget.${method} on instances of EventTarget`);
        };
        add = (target, type, listener, options) => {
            let capture = false, once = false, passive = false, signal = undefined;
            if (typeof options === 'object' && options !== null) {
                capture = !!options.capture;
                once = !!options.once;
                passive = !!options.passive;
                signal = options.signal;
                if (signal !== undefined && !isSignal(signal)) throw new TypeError('Type error');
            } else {
                capture = !!options;
            }
            if (listener === null || listener === undefined) {
                process.emitWarning(`addEventListener called with ${listener} listener, which has no effect.`, 'AddEventListenerArgumentTypeWarning');
                return;
            }
            if (!isListener(listener)) throw notListener('addEventListener');
            if (signal !== undefined && signal.aborted) return;
            const lists = target.#lists ??= new Map();
            const list = lists.get(type);
            const record = { type, listener, capture, once, passive, removed: false, signal };
            if (list === undefined) {
                lists.set(type, [record]);
            } else {
                for (let i = 0; i < list.length; i++) if (list[i].listener === listener && list[i].capture === capture) return;
                if (target.#dispatching === 0) list.push(record);
                else lists.set(type, [...list, record]);
            }
            if (capture) target.#captures = true;
            if (signal !== undefined) onAbort(signal, record, target);
            if (target.#changed !== undefined) target.#changed();
        };
        drop = (target, record) => {
            if (record.removed) return;
            record.removed = true;
            const lists = target.#lists, list = lists.get(record.type);
            if (list.length === 1) {
                // (An empty list is kept for the next listener, unless the target has seen many types.)
                if (lists.size > 8) lists.delete(record.type);
                else if (target.#dispatching === 0) list.pop();
                else lists.set(record.type, []);
            } else if (target.#dispatching === 0) {
                list.splice(list.indexOf(record), 1);
            } else {
                lists.set(record.type, list.filter((r) => r !== record));
            }
            if (record.signal !== undefined) offAbort(record.signal, record);
            if (target.#changed !== undefined) target.#changed();
        };
        listenersOf = (target, type) => {
            const list = target.#lists === null ? undefined : target.#lists.get(type);
            return list === undefined ? [] : list.map((r) => r.listener);
        };
        fire = (target, type) => {
            const list = target.#lists === null ? undefined : target.#lists.get(type);
            if (list !== undefined && list.length !== 0) target.#dispatch(type, new Event(type), true);
        };
        watch = (target, changed) => { target.#changed = changed; };
    }
}
const notListener = (method) => makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `Argument 2 ('listener') to EventTarget.${method} must be an object`);

// ---- AbortController and AbortSignal ----
const kCreate = Symbol('create');
// Reasons that are made when somebody asks for them.
const kAborted = { message: 'The operation was aborted.', name: 'AbortError' }, kTimedOut = { message: 'The operation timed out.', name: 'TimeoutError' };

let abortSignal;  // (signal, reason)
let isSignal;
let sourcesOf;
let onAbort;   // (signal, record, target): the listener is taken away when the signal is aborted
let offAbort;  // (signal, record)

/// The handler of `onabort`: { fn }. Of signals made by `any`: those that this one aborts (weakly held: `kept` has the ones that
/// somebody listens to), and, of such a signal, the ones that abort it.
class More {
    handler = null;
    dependents = null;
    kept = null;
    sources = null;
}
class AbortSignal extends EventTarget {
    #aborted = false;
    #reason = undefined;
    #removals = null;  // the listeners elsewhere that go when this is aborted: record -> target
    #more = null;  // what few signals have
    constructor(key = undefined) {
        if (key !== kCreate) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
        super();
    }
    get aborted() { return this.#aborted; }
    get reason() {
        const reason = this.#reason;
        return reason === kAborted || reason === kTimedOut ? (this.#reason = new DOMException(reason.message, reason.name)) : reason;
    }
    get onabort() { return this.#more === null || this.#more.handler === null ? null : this.#more.handler.fn; }
    set onabort(fn) {
        const more = this.#more ??= new More();
        if (more.handler === null) {
            // One listener, at the place of the first handler set.
            const handler = more.handler = { fn: null };
            this.addEventListener('abort', (event) => {
                if (typeof handler.fn === 'function' && handler.fn.call(this, event) === false) event.preventDefault();
            });
        }
        more.handler.fn = typeof fn === 'function' || typeof fn === 'object' ? fn : null;
    }
    throwIfAborted() { if (this.#aborted) throw this.reason; }
    static abort(reason = undefined) {
        const s = new AbortSignal(kCreate);
        s.#aborted = true;
        s.#reason = reason === undefined ? kAborted : reason;
        return s;
    }
    static timeout(milliseconds) {
        if (arguments.length === 0) throw missing();
        if (typeof milliseconds === 'bigint') throw new TypeError("Conversion from 'BigInt' to 'number' is not allowed.");
        const ms = Math.trunc(Number(milliseconds));
        if (!(ms >= 0 && ms <= Number.MAX_SAFE_INTEGER)) throw new TypeError(`Value ${Number(milliseconds)} is outside the range [0, 9007199254740991]`);
        const s = new AbortSignal(kCreate);
        const timers = internal.fakeTimers && internal.fakeTimers.abort ? internal.fakeTimers : { setTimeout };
        timers.setTimeout(abortSignal, Math.min(ms, 2 ** 31 - 1), s, kTimedOut).unref();
        return s;
    }
    static any(signals) {
        if (signals === undefined || signals === null) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'signals can not be converted to sequence');
        const list = Array.isArray(signals) ? signals : [...signals];
        for (let i = 0; i < list.length; i++) if (!isSignal(list[i])) throw codes.ERR_INVALID_ARG_TYPE(`signals[${i}]`, 'AbortSignal', list[i]);
        const s = new AbortSignal(kCreate);
        for (let i = 0; i < list.length; i++) {
            if (list[i].#aborted) {
                s.#aborted = true;
                s.#reason = list[i].reason;
                return s;
            }
        }
        s.#more = new More();
        s.#more.sources = [];
        const ref = new WeakRef(s);
        for (let i = 0; i < list.length; i++) {
            // (What aborts a signal of `any` aborts this one itself.)
            const sources = sourcesOf(list[i]);
            if (sources === null) s.#follow(list[i], ref);
            else for (let k = 0; k < sources.length; k++) s.#follow(sources[k], ref);
        }
        watch(s, () => s.#keep());
        return s;
    }
    #follow(source, ref) {
        if (this.#more.sources.includes(source)) return;
        this.#more.sources.push(source);
        const refs = (source.#more ??= new More()).dependents ??= { list: [], most: 16 };
        if (refs.list.length >= refs.most) {
            refs.list = refs.list.filter((r) => r.deref() !== undefined);
            refs.most = Math.max(16, 2 * refs.list.length);
        }
        refs.list.push(ref);
    }
    /// Its sources hold a signal of `any` as long as something waits for it.
    #keep() {
        const waited = (this.#removals !== null && this.#removals.size !== 0) || listenersOf(this, 'abort').length !== 0;
        for (const source of this.#more.sources) {
            const more = source.#more;
            if (waited) (more.kept ??= new Set()).add(this);
            else if (more.kept !== null) more.kept.delete(this);
        }
    }
    static {
        sourcesOf = (signal) => (signal.#more === null ? null : signal.#more.sources);
        isSignal = (value) => typeof value === 'object' && value !== null && #aborted in value;
        onAbort = (signal, record, target) => {
            (signal.#removals ??= new Map()).set(record, target);
            if (sourcesOf(signal) !== null) signal.#keep();
        };
        offAbort = (signal, record) => {
            if (signal.#removals === null || !signal.#removals.delete(record)) return;
            if (sourcesOf(signal) !== null) signal.#keep();
        };
        abortSignal = (signal, reason) => {
            if (signal.#aborted) return;
            signal.#aborted = true;
            signal.#reason = reason;
            const all = [signal];
            const more = signal.#more;
            if (more !== null && more.dependents !== null) {
                for (const ref of more.dependents.list) {
                    const s = ref.deref();
                    if (s === undefined || s.#aborted) continue;
                    s.#aborted = true;
                    s.#reason = signal.reason;
                    all.push(s);
                }
                more.dependents = more.kept = null;
            }
            for (let i = 0; i < all.length; i++) {
                const s = all[i], removals = s.#removals;
                s.#removals = null;
                if (removals !== null) for (const [record, target] of removals) drop(target, record);
                fire(s, 'abort');
            }
        };
    }
}

class AbortController {
    #signal = null;  // (made when somebody asks for it)
    get signal() { return this.#signal ??= new AbortSignal(kCreate); }
    abort(reason = undefined) {
        if (!(#signal in this)) throw makeError(TypeError, 'ERR_INVALID_THIS', 'Can only call AbortController.abort on instances of AbortController');
        if (this.#signal === null) this.#signal = AbortSignal.abort(reason);
        else abortSignal(this.#signal, reason === undefined ? kAborted : reason);
    }
}

/// Gives the members of a class of the Web what they have there: they are enumerable, and the prototype has the class's name.
const interfaces = new WeakSet();  // their prototypes
function asInterface(C) {
    interfaces.add(C.prototype);
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(C.prototype)))
        if (name !== 'constructor' && !d.enumerable && d.configurable) Object.defineProperty(C.prototype, name, { ...d, enumerable: true });
    Object.defineProperty(C.prototype, Symbol.toStringTag, { value: C.name, configurable: true });
}
[Event, CustomEvent, EventTarget, AbortSignal, AbortController].forEach(asInterface);
Object.defineProperty(DOMException.prototype, Symbol.toStringTag, { value: 'DOMException', configurable: true });

module.exports = { Event, EventTarget, CustomEvent, AbortController, AbortSignal, DOMException, listenersOf, asInterface, interfaces };
