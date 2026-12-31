// MessageChannel, MessagePort and BroadcastChannel, on mailboxes that the whole process sees (natives_channel.cpp): a
// port moves to another thread inside a message, and a broadcast reaches the channels of every thread. A message is a
// structured clone (internal/serialize).
'use strict';

const { EventTarget, Event, DOMException } = require('web/events');
const ser = require('internal/serialize');
const asyncContext = require('internal/async_context');
const nc = native.channel;

const kState = Symbol('state');
const kCreate = Symbol('create');
// mailbox -> the port or channel that gets its messages.
const live = new Map();
// node:worker_threads' markAsUntransferable and markAsUncloneable.
const untransferable = new WeakSet();
const uncloneable = new WeakSet();

function codeError(message, code) {
    const e = new TypeError(message);
    e.code = code;
    return e;
}
const cloneError = (message) => new DOMException(message, 'DataCloneError');

/// An event handler attribute (`onmessage`): one listener, at the place of the first handler set. `armed(target)` runs
/// when a handler is set.
function handlerAttribute(proto, type, armed) {
    const key = Symbol('on' + type);
    Object.defineProperty(proto, 'on' + type, {
        enumerable: true,
        configurable: true,
        get() { const h = this[key]; return h === undefined ? null : h.fn; },
        set(fn) {
            let h = this[key];
            if (h === undefined) {
                h = { fn: null };
                Object.defineProperty(this, key, { value: h });
                EventTarget.prototype.addEventListener.call(this, type, function (event) { if (h.fn !== null) return h.fn.call(this, event); });
            }
            h.fn = typeof fn === 'function' ? fn : null;
            if (armed !== undefined && h.fn !== null) armed(this);
        },
    });
}

// ---- the transfer list ----
/// The second argument of postMessage (a list, or `{ transfer }`) checked: its ports and its buffers, or null for none.
function moving(options, source) {
    let list = options;
    if (options !== null && typeof options === 'object' && typeof options[Symbol.iterator] !== 'function') list = options.transfer;
    if (list === undefined || list === null) return null;
    const ports = [], buffers = [];
    for (const item of list) {
        if (item instanceof MessagePort) {
            if (item === source) throw cloneError('Transfer list contains source port');
            if (ports.includes(item)) throw cloneError('Transfer list contains duplicate MessagePort');
            ports.push(item);
        } else if (item instanceof ArrayBuffer) {
            if (untransferable.has(item)) throw cloneError('Cannot transfer object marked as untransferable');
            if (buffers.includes(item)) throw cloneError('Transfer list contains duplicate ArrayBuffer');
            if (item.detached) throw cloneError('The object can not be cloned.');
            buffers.push(item);
        } else throw cloneError('Found invalid value in transferList.');
    }
    return ports.length === 0 && buffers.length === 0 ? null : { ports, buffers };
}
/// The message is written: its buffers are empty here now. (The native took the memory of those in `taken`, or will.)
function emptied(t, taken) {
    for (const b of t.buffers) if (!b.detached && (taken === undefined || !taken.includes(b))) b.transfer();
}
/// And its ports are no longer at home here.
function moved(t) {
    for (const p of t.ports) {
        const s = p[kState];
        if (s.id === 0) continue;
        nc.detach(s.id);
        live.delete(s.id);
        s.id = 0;
        s.refed = false;
    }
}
/// `send(bytes, length)` with `value` and what moves with it (`t` of `moving`).
function sendWith(value, t, send) {
    if (t === null) return ser.serializeFor(value, send);
    // (They move before the message goes: its reader, on another thread, may take them at once.)
    ser.serializeFor(value, (bytes, length, buffers) => {
        moved(t);
        send(bytes, length, buffers);
        emptied(t);
    }, t.ports, t.buffers);
}
/// `value` as bytes of its own, with what `transfer` lists; `buffers` as for `serialize`.
function pack(value, transfer, buffers) {
    const t = moving(transfer, null);
    if (t === null) return ser.serialize(value, undefined, buffers);
    const bytes = ser.serialize(value, t.ports, buffers, t.buffers);
    moved(t);
    emptied(t, buffers);
    return bytes;
}

ser.hooks.id = (port) => port[kState].id;
ser.hooks.object = (w, v) => {
    if (uncloneable.has(v)) throw cloneError('The object can not be cloned.');
    if (!(v instanceof MessagePort)) return false;
    const i = w.ports === null ? -1 : w.ports.indexOf(v);
    if (i < 0) throw cloneError('Object that needs transfer was found in message but not listed in transferList');
    w.byte(24);  // serialize.js T.port
    w.uint(i);
    return true;
};
/// A port that came inside a message: at home here from now on.
function arrive(id) {
    const port = new MessagePort(kCreate, id);
    if (!nc.attach(id)) port[kState].id = 0;
    return port;
}

const contextNow = () => (asyncContext.used ? asyncContext.get() : undefined);

// ---- MessagePort ----
let postId = 0;
const postBytes = (bytes, length, buffers) => nc.post(postId, bytes, length, buffers);

/// Messages come from now on (those that waited too); `ref`: the port may hold the loop open.
function startPort(port, ref) {
    const s = port[kState];
    if (ref) s.refed = true;
    if (s.id === 0) return;
    if (ref) nc.ref(s.id, true);
    if (s.started) return;
    s.started = true;
    live.set(s.id, port);
    if (!s.refed) nc.ref(s.id, false);
    nc.start(s.id);
}

class MessagePort extends EventTarget {
    constructor() {
        if (arguments[0] !== kCreate) throw codeError('Constructor cannot be called', 'ERR_CONSTRUCT_CALL_INVALID');
        super();
        Object.defineProperty(this, kState, { value: { id: arguments[1], started: false, refed: false, context: contextNow() } });
    }
    postMessage(message) {
        if (arguments.length === 0) throw codeError('Not enough arguments', 'ERR_MISSING_ARGS');
        const t = moving(arguments[1], this);
        postId = this[kState].id;
        if (t === null && postId !== 0 && !ser.hooks.marked && nc.postData(postId, message)) return;
        // (A closed port takes the message and drops it.)
        sendWith(message, t, postId === 0 ? () => {} : postBytes);
    }
    start() { startPort(this, false); }
    close() {
        const s = this[kState];
        if (s.id === 0) return;
        const id = s.id;
        s.id = 0;
        s.refed = false;
        live.set(id, this);  // for its own 'close' event
        nc.close(id);
    }
    ref() {
        const s = this[kState];
        s.refed = true;
        if (s.id !== 0) nc.ref(s.id, true);
    }
    unref() {
        const s = this[kState];
        s.refed = false;
        if (s.id !== 0) nc.ref(s.id, false);
    }
    hasRef() { return this[kState].refed; }
    // A 'message' listener starts the port, as setting onmessage does.
    addEventListener(type, listener, options) {
        super.addEventListener(type, listener, options);
        if (type === 'message' && listener !== null && listener !== undefined) startPort(this, true);
    }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        const s = this[kState];
        return 'MessagePort [EventTarget] ' + inspect({ active: s.id !== 0, refed: s.refed }, options);
    }
}
handlerAttribute(MessagePort.prototype, 'message', (port) => startPort(port, true));
handlerAttribute(MessagePort.prototype, 'messageerror');
for (const name of ['postMessage', 'start', 'close', 'ref', 'unref', 'hasRef']) Object.defineProperty(MessagePort.prototype, name, { enumerable: true });
Object.defineProperty(MessagePort.prototype, Symbol.toStringTag, { value: 'MessagePort', configurable: true });

class MessageChannel {
    constructor() {
        const [a, b] = nc.pair();
        Object.defineProperty(this, kState, { value: [new MessagePort(kCreate, a), new MessagePort(kCreate, b)] });
    }
    get port1() { return this[kState][0]; }
    get port2() { return this[kState][1]; }
}
for (const name of ['port1', 'port2']) Object.defineProperty(MessageChannel.prototype, name, { enumerable: true });
Object.defineProperty(MessageChannel.prototype, Symbol.toStringTag, { value: 'MessageChannel', configurable: true });

// ---- BroadcastChannel ----
const castBytes = (bytes, length, buffers) => nc.broadcast(postId, bytes, length, buffers);

class BroadcastChannel extends EventTarget {
    constructor(name) {
        if (arguments.length === 0) throw codeError('Not enough arguments', 'ERR_MISSING_ARGS');
        super();
        name = String(name);
        const id = nc.open(name);
        Object.defineProperty(this, kState, { value: { id, name, context: contextNow() } });
        live.set(id, this);
    }
    get name() { return this[kState].name; }
    postMessage(message) {
        if (arguments.length === 0) throw codeError('Not enough arguments', 'ERR_MISSING_ARGS');
        const s = this[kState];
        if (s.id === 0) throw new DOMException('This BroadcastChannel is closed', 'InvalidStateError');
        postId = s.id;
        if (ser.hooks.marked || !nc.broadcastData(s.id, message)) ser.serializeFor(message, castBytes);
    }
    close() {
        const s = this[kState];
        if (s.id === 0) return;
        nc.close(s.id);
        live.delete(s.id);
        s.id = 0;
    }
    ref() { if (this[kState].id !== 0) nc.ref(this[kState].id, true); }
    unref() {
        if (this[kState].id !== 0) nc.ref(this[kState].id, false);
        return this;
    }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        const s = this[kState];
        return 'BroadcastChannel ' + inspect({ name: s.name, active: s.id !== 0 }, options);
    }
}
handlerAttribute(BroadcastChannel.prototype, 'message');
handlerAttribute(BroadcastChannel.prototype, 'messageerror');
for (const name of ['name', 'postMessage', 'close', 'ref', 'unref']) Object.defineProperty(BroadcastChannel.prototype, name, { enumerable: true });
Object.defineProperty(BroadcastChannel.prototype, Symbol.toStringTag, { value: 'BroadcastChannel', configurable: true });

// ---- what the mailboxes give ----
nc.listen((id, bytes, whole, buffers) => {
    const target = live.get(id);
    if (target === undefined) return;
    if (!asyncContext.used) return give(target, id, bytes, whole, buffers);
    // (In the async context that made the port, as in Node.)
    const around = asyncContext.enter(target[kState].context);
    try { give(target, id, bytes, whole, buffers); } finally { asyncContext.set(around); }
});
function give(target, id, bytes, whole, buffers) {
    if (bytes === null && whole !== true) {
        // The port closed, or its peer did: then this one closes too.
        live.delete(id);
        const s = target[kState];
        if (s.id !== 0) {
            s.id = 0;
            s.refed = false;
            nc.close(id);
        }
        target.dispatchEvent(new Event('close'));
        return;
    }
    const { MessageEvent } = require('web/websocket');
    if (whole === true) return void target.dispatchEvent(new MessageEvent('message', { data: bytes }));
    let data;
    try { data = ser.deserializeFrom(bytes, buffers); } catch { return void target.dispatchEvent(new MessageEvent('messageerror')); }
    target.dispatchEvent(new MessageEvent('message', { data, ports: ser.lastPorts() }));
}

/// node:worker_threads' receiveMessageOnPort: the port's next message, taken out of turn.
function receive(port) {
    const s = port[kState];
    const taken = s.id === 0 ? undefined : nc.take(s.id);
    if (taken === undefined) return undefined;
    return { message: taken.length === 1 ? taken[0] : ser.deserialize(taken[0], taken[1]) };
}

module.exports = { MessageChannel, MessagePort, BroadcastChannel, moving, sendWith, pack, arrive, receive, untransferable, uncloneable };
