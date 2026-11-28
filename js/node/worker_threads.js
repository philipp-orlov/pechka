// node:worker_threads (match-bun.md T5-14): Worker, isMainThread, parentPort, workerData, threadId, MessageChannel
// within one thread. Each worker is a runtime on a thread of its own (natives_worker.cpp); messages are structured
// clones (internal/serialize).
'use strict';

const EventEmitter = require('node/events');
const { startWorker } = require('internal/worker_core');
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
    }
    postMessage(value) { nw.send(this._id, require('internal/serialize').serialize(value)); }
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

/// A pair of ports within one thread: what one posts, the other receives (on a later turn, as a clone).
class MessagePort extends EventEmitter {
    constructor() { super(); this._other = null; this._closed = false; }
    postMessage(value) {
        const other = this._other;
        if (this._closed || !other) return;
        const { serialize, deserialize } = require('internal/serialize');
        const bytes = serialize(value);
        setImmediate(() => { if (!other._closed) other.emit('message', deserialize(bytes)); });
    }
    close() { this._closed = true; if (this._other) this._other._closed = true; this.emit('close'); }
    start() {}
    ref() {}
    unref() {}
}
class MessageChannel {
    constructor() {
        this.port1 = new MessagePort();
        this.port2 = new MessagePort();
        this.port1._other = this.port2;
        this.port2._other = this.port1;
    }
}

module.exports = {
    Worker, MessageChannel, MessagePort, isMainThread, threadId: nw.threadId,
    parentPort: scope ? scope.parentPort : null,
    workerData: scope ? (scope.workerData === undefined ? null : scope.workerData) : null,
    resourceLimits: {},
    SHARE_ENV: Symbol.for('nodejs.worker_threads.SHARE_ENV'),
    markAsUntransferable() {},
    receiveMessageOnPort() { return undefined; },
    getEnvironmentData() { return undefined; },
    setEnvironmentData() {},
};
