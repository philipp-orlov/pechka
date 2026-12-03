// The Web Worker (Bun's: a path, a file: URL or a URL object; Bun's options argv and workerData too). The same runtime
// per thread as node:worker_threads' Worker; events as the HTML standard has them, and Bun's 'open' and 'close'.
'use strict';

const { EventTarget, Event } = require('web/events');
const { startWorker, serialize } = require('internal/worker_core');
const nw = native.worker;

class Worker extends EventTarget {
    constructor(url, options = {}) {
        super();
        this.onmessage = null;
        this.onerror = null;
        this.onmessageerror = null;
        const { MessageEvent, ErrorEvent } = require('web/websocket');
        const handle = startWorker(url, options, {
            online: () => this.dispatchEvent(new Event('open')),
            message: (data, ports) => {
                const e = new MessageEvent('message', { data, ports });
                if (typeof this.onmessage === 'function') this.onmessage(e);
                this.dispatchEvent(e);
            },
            error: (error) => {
                const e = new ErrorEvent('error', { message: error && error.message, error });
                if (typeof this.onerror === 'function') this.onerror(e);
                this.dispatchEvent(e);
            },
            exit: (code) => {
                const { CloseEvent } = require('web/websocket');
                this._exited = true;
                this.dispatchEvent(new CloseEvent('close', { code }));
            },
        });
        this._id = handle.id;
        this.threadId = handle.threadId;
    }
    postMessage(value, transfer) { require('internal/worker_core').sendTo(this._id, value, transfer); }
    terminate() { if (!this._exited) nw.terminate(this._id); }
    ref() { nw.ref(this._id, true); }
    unref() { nw.ref(this._id, false); }
}

module.exports = { Worker };
