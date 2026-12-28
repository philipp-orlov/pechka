// node:worker_threads (match-bun.md T5-14): Worker, isMainThread, parentPort, workerData, threadId, and the ports and
// channels of web/message. Each worker is a runtime on a thread of its own (natives_worker.cpp); messages are structured
// clones (internal/serialize).
'use strict';

const EventEmitter = require('node/events');
const { startWorker, sendTo } = require('internal/worker_core');
const nw = native.worker;
const isMainThread = !nw.isWorker;
const scope = isMainThread ? null : require('internal/worker_scope');

class Worker extends EventEmitter {
    constructor(filename, options = {}) {
        super();
        this._exitCode = undefined;
        this._waiting = [];
        const handle = startWorker(filename, options, {
            online: () => this.emit('online'),
            message: (v) => this.emit('message', v),
            error: (e) => this.emit('error', e),
            exit: (code) => {
                this._exitCode = code;
                this.emit('exit', code);
                for (const resolve of this._waiting.splice(0)) resolve(code);
            },
        });
        this._id = handle.id;
        this.threadId = handle.threadId;
        require('internal/diagnostics').publish('worker_threads', { worker: this });
    }
    postMessage(value, transferList) { sendTo(this._id, value, transferList); }
    terminate() {
        if (this._exitCode !== undefined) return Promise.resolve(undefined);
        return new Promise((resolve) => {
            this._waiting.push(resolve);
            nw.terminate(this._id);
        });
    }
    ref() { nw.ref(this._id, true); }
    unref() { nw.ref(this._id, false); }
}

// The global MessagePort with an EventEmitter's methods, as node's: a listener gets the message, not the event. The
// methods are on a prototype of their own between MessagePort's and EventTarget's.
const { MessageChannel, MessagePort, BroadcastChannel, receive, untransferable, uncloneable } = require('web/message');
const kWrapped = Symbol('listeners');
/// The record of `fn` for events `type` on `port`; with `make`, a new one.
function wrapped(port, type, fn, make) {
    let map = port[kWrapped];
    if (map === undefined) Object.defineProperty(port, kWrapped, { value: (map = new Map()) });
    let list = map.get(type);
    if (list === undefined) map.set(type, (list = []));
    if (make) {
        const record = { fn, call: null };
        list.push(record);
        return record;
    }
    const i = list.findIndex((r) => r.fn === fn);
    return i < 0 ? undefined : list.splice(i, 1)[0];
}
const emitter = {
    on(type, fn) {
        const record = wrapped(this, type, fn, true);
        record.call = (event) => fn.call(this, type === 'message' ? event.data : undefined);
        this.addEventListener(type, record.call);
        return this;
    },
    off(type, fn) {
        const record = wrapped(this, type, fn, false);
        if (record !== undefined) this.removeEventListener(type, record.call);
        return this;
    },
    once(type, fn) {
        const record = wrapped(this, type, fn, true);
        record.call = (event) => {
            this.off(type, fn);
            fn.call(this, type === 'message' ? event.data : undefined);
        };
        this.addEventListener(type, record.call);
        return this;
    },
    emit(type, value) {
        const { MessageEvent } = require('web/websocket');
        this.dispatchEvent(new MessageEvent(type, { data: value }));
        return this;
    },
    addListener(type, fn) { return this.on(type, fn); },
    removeListener(type, fn) { return this.off(type, fn); },
    listenerCount(type) { return require('web/events').listenersOf(this, type).length; },
    eventNames() { return this[kWrapped] === undefined ? [] : [...this[kWrapped].keys()].filter((type) => this[kWrapped].get(type).length > 0); },
    removeAllListeners(type) {
        const map = this[kWrapped];
        if (map === undefined) return this;
        for (const [name, list] of map) {
            if (type !== undefined && name !== type) continue;
            for (const record of list.splice(0)) this.removeEventListener(name, record.call);
        }
        return this;
    },
    setMaxListeners() { return this; },
    getMaxListeners() { return 10; },
};
for (const name of Object.keys(emitter)) Object.defineProperty(emitter, name, { enumerable: false });
Object.setPrototypeOf(emitter, Object.getPrototypeOf(MessagePort.prototype));
Object.setPrototypeOf(MessagePort.prototype, emitter);

function receiveMessageOnPort(port) {
    if (!(port instanceof MessagePort)) {
        const e = new TypeError('The "port" argument must be a MessagePort instance');
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    return receive(port);
}

const { environment } = require('internal/worker_core');
if (scope && scope.environmentData) for (const [k, v] of scope.environmentData) environment.set(k, v);
function setEnvironmentData(key, value) {
    if (value === undefined) environment.delete(key);
    else environment.set(key, value);
}
function getEnvironmentData(key) { return environment.get(key); }

function markAsUntransferable(object) { if (object !== null && typeof object === 'object') untransferable.add(object); }
function isMarkedAsUntransferable(object) { return object !== null && typeof object === 'object' && untransferable.has(object); }
function markAsUncloneable(object) {
    if (object === null || typeof object !== 'object') return;
    uncloneable.add(object);
    require('internal/serialize').hooks.marked = true;
}
function moveMessagePortToContext(port, contextifiedSandbox) {
    const e = new Error('worker_threads.moveMessagePortToContext is not yet implemented in Bun.');
    e.name = 'NotImplementedError';
    e.code = 'ERR_NOT_IMPLEMENTED';
    throw e;
}
/// (No thread listens for 'workerMessage' here yet: only the errors.)
async function postMessageToThread(threadId, value, transferList, timeout) {
    const same = threadId === nw.threadId;
    const e = new Error(same ? 'Cannot send a message to the same thread.' : 'The destination thread no longer exists or is not listening for `workerMessage` events.');
    e.code = same ? 'ERR_WORKER_MESSAGING_SAME_THREAD' : 'ERR_WORKER_MESSAGING_FAILED';
    throw e;
}

module.exports = {
    Worker, workerData: scope ? (scope.workerData === undefined ? null : scope.workerData) : null,
    parentPort: scope ? scope.parentPort : null,
    resourceLimits: {}, isMainThread, isInternalThread: false, MessageChannel, BroadcastChannel, MessagePort,
    getEnvironmentData, setEnvironmentData, markAsUntransferable, markAsUncloneable, isMarkedAsUntransferable,
    moveMessagePortToContext, postMessageToThread, receiveMessageOnPort,
    SHARE_ENV: Symbol.for('nodejs.worker_threads.SHARE_ENV'), threadId: nw.threadId, threadName: '',
};
