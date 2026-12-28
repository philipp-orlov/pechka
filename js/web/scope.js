// The global scope's Web members on the main thread, as Bun has them: the event target functions and the onerror and
// onmessage handlers (a worker has its own: internal/worker_scope), postMessage, and alert, confirm and prompt, which
// read a line from the standard input.
'use strict';

const { EventTarget, listenersOf } = require('web/events');

const scope = new EventTarget();
function addEventListener(type, listener) {
    scope.addEventListener(type, listener, arguments[2]);
    hold();
}
function removeEventListener(type, listener) {
    scope.removeEventListener(type, listener, arguments[2]);
    hold();
}
function dispatchEvent(event) {
    const result = scope.dispatchEvent(event);
    hold();  // (a listener added with `once` is gone)
    return result;
}
/// (The main thread has nobody to post to.)
function postMessage(message) {}

// onerror and onmessage: one listener each, at the place of the first handler set.
const handlers = { onerror: null, onmessage: null };
function setHandler(name, fn) {
    if (handlers[name] === null) {
        handlers[name] = { fn: null };
        const h = handlers[name];
        scope.addEventListener(name.slice(2), (event) => { if (h.fn !== null) return h.fn.call(globalThis, event); });
    }
    handlers[name].fn = typeof fn === 'function' ? fn : null;
    hold();
}
/// A 'message' listener or an onmessage handler holds the loop open, as in Bun.
function hold() {
    const empty = handlers.onmessage !== null && handlers.onmessage.fn === null ? 1 : 0;
    native.channel.hold(listenersOf(scope, 'message').length > empty);
}

/// A line of the standard input without its end; null at the end of the input.
function readLine() {
    const fs = require('node/fs');
    const byte = new Uint8Array(1), bytes = [];
    for (;;) {
        let n;
        try { n = fs.readSync(0, byte, 0, 1, null); } catch { n = 0; }
        if (n === 0) {
            if (bytes.length === 0) return null;
            break;
        }
        if (byte[0] === 10) break;
        bytes.push(byte[0]);
    }
    if (bytes[bytes.length - 1] === 13) bytes.pop();
    return native.text.decodeUtf8(new Uint8Array(bytes), 0, bytes.length, false, false);
}
function alert(message) {
    native.write(1, (arguments.length === 0 ? 'Alert' : String(message)) + ' [Enter] ');
    readLine();
}
function confirm(message) {
    native.write(1, (arguments.length === 0 ? 'Confirm' : String(message)) + ' [y/N] ');
    const line = readLine();
    return line === 'y' || line === 'Y';
}
function prompt(message) {
    const fallback = arguments[1];
    native.write(1, (arguments.length === 0 ? 'Prompt' : String(message)) + ' ' + (fallback === undefined ? '' : `[${fallback}] `));
    const line = readLine();
    if (line === null) return null;
    if (line === '') return fallback === undefined ? null : String(fallback);
    return line;
}

module.exports = {
    addEventListener, removeEventListener, dispatchEvent, postMessage, alert, confirm, prompt,
    handler: (name) => (handlers[name] === null ? null : handlers[name].fn), setHandler,
};
