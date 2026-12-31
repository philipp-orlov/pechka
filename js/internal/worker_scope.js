// The worker's own side, set up before its program runs: parentPort (node:worker_threads) and the Web globals
// (self.onmessage, postMessage, addEventListener). A message from the parent goes to both. The worker stays alive
// while one of them listens for messages.
'use strict';

const EventEmitter = require('node/events');
const { serialize, deserialize, serializeFor, deserializeFrom, lastPorts, hooks } = require('internal/serialize');
const postBytes = (bytes, length, buffers) => nw.post(bytes, length, buffers);
const nw = native.worker;

let webListeners = 0;
const keep = () => nw.keepAlive(parentPort.listenerCount('message') > 0 || webListeners > 0);

class MessagePort extends EventEmitter {
    constructor() {
        super();
        this.on('newListener', (name) => { if (name === 'message') process.nextTick(keep); });
        this.on('removeListener', (name) => { if (name === 'message') keep(); });
    }
    postMessage(value, transfer) { post(value, transfer); }
    close() { this.removeAllListeners('message'); keep(); }
    ref() { keep(); }
    unref() { nw.keepAlive(false); }
    start() {}
}
/// `value` to the parent; `transfer`: the buffers and ports that move with it.
function post(value, transfer) {
    if (transfer === undefined) {
        if (hooks.marked || !nw.postData(value)) serializeFor(value, postBytes);
        return;
    }
    const { moving, sendWith } = require('web/message');
    sendWith(value, moving(transfer, null), postBytes);
}
const parentPort = new MessagePort();

// The Web side: globalThis is the worker's scope, an EventTarget with onmessage.
const { EventTarget } = require('web/events');
const scope = new EventTarget();
let onmessage = null;
Object.defineProperty(globalThis, 'onmessage', {
    configurable: true,
    enumerable: true,
    get() { return onmessage; },
    set(fn) {
        if ((typeof onmessage === 'function') !== (typeof fn === 'function')) webListeners += typeof fn === 'function' ? 1 : -1;
        onmessage = typeof fn === 'function' ? fn : null;
        keep();
    },
});
for (const name of ['addEventListener', 'removeEventListener']) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value(type, listener, opts) {
            if (type === 'message') webListeners += name === 'addEventListener' ? 1 : -1;
            scope[name](type, listener, opts);
            keep();
        },
    });
}
Object.defineProperty(globalThis, 'dispatchEvent', { configurable: true, writable: true, value: (e) => scope.dispatchEvent(e) });
Object.defineProperty(globalThis, 'postMessage', { configurable: true, writable: true, value: (value, transfer) => { post(value, transfer); } });
Object.defineProperty(globalThis, 'close', { configurable: true, writable: true, value: () => process.exit(0) });

nw.onMessage((payload, whole, buffers) => {
    const value = whole === true ? payload : deserializeFrom(payload, buffers);  // the bytes are in a buffer the next message overwrites
    parentPort.emit('message', value);
    if (onmessage || webListeners) {
        const { MessageEvent } = require('web/websocket');
        const event = new MessageEvent('message', { data: value, ports: whole === true ? undefined : lastPorts() });
        if (onmessage) onmessage.call(globalThis, event);
        scope.dispatchEvent(event);
    }
});

/// An error nobody in the worker handled: to the parent's 'error', then the worker ends with 1.
function reportToParent(e) {
    let bytes;
    try { bytes = serialize(e); } catch { bytes = serialize(new Error(String(e))); }
    nw.error(bytes);
}

// What the parent gave at the start: the workerData, with the environment data before it when there is some.
let workerData, environmentData;
const given = nw.takeData();
if (given !== undefined) {
    const [data, buffers] = given;
    if (data[0] !== 0) workerData = deserialize(data, buffers);
    else {
        const n = new DataView(data.buffer, data.byteOffset).getUint32(1);
        environmentData = deserialize(data.subarray(5, 5 + n), buffers);
        workerData = deserialize(data.subarray(5 + n), buffers);
    }
}

module.exports = { parentPort, workerData, environmentData, reportToParent };
