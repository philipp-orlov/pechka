// node:inspector. pechka has no debugger protocol: a session connects, and each command answers "wasn't found", as
// Bun's does.
'use strict';
const EventEmitter = require('node/events');
const { codes, makeError } = require('internal/errors');

class Session extends EventEmitter {
    #connected = false;
    connect() {
        if (this.#connected) throw makeError(Error, 'ERR_INSPECTOR_ALREADY_CONNECTED', 'The inspector session is already connected');
        this.#connected = true;
    }
    connectToMainThread() {
        if (require('node/worker_threads').isMainThread) throw makeError(Error, 'ERR_INSPECTOR_NOT_WORKER', 'Current thread is not a worker');
        this.connect();
    }
    disconnect() { this.#connected = false; }
    post(method, params, callback) {
        if (typeof method !== 'string') throw codes.ERR_INVALID_ARG_TYPE('method', 'string', method);
        if (typeof params === 'function') { callback = params; params = undefined; }
        if (callback !== undefined && typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
        if (!this.#connected) throw makeError(Error, 'ERR_INSPECTOR_NOT_CONNECTED', 'Session is not connected');
        const e = makeError(Error, 'ERR_INSPECTOR_COMMAND', `Inspector error -32601: '${method}' wasn't found`);
        if (callback) process.nextTick(callback, e);
    }
}

function open(port, host, wait) { throw makeError(Error, 'ERR_INSPECTOR_NOT_AVAILABLE', 'Inspector is not available'); }
function close() {}
function url() { return undefined; }
function waitForDebugger() { throw makeError(Error, 'ERR_INSPECTOR_NOT_ACTIVE', 'Inspector is not active'); }

module.exports = { console, open, close, url, waitForDebugger, Session };
