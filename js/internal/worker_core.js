// Starting a worker (node:worker_threads' Worker and the Web Worker share it): the script's path or source, the
// serialized workerData, and the events the native side sends (natives_worker.cpp).
'use strict';

const path = require('node/path');
const { serialize, deserialize, serializeFor, deserializeFrom, lastPorts, hooks } = require('internal/serialize');

/// A file: URL, a URL object or a path (relative to the working directory) as an absolute path.
function scriptPath(target) {
    if (target instanceof URL) target = target.href;
    target = String(target);
    if (target.startsWith('file:')) return require('node/url').fileURLToPath(target);
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
        throw new TypeError(`The worker script must be a file path or a file: URL, not ${target}`);
    }
    return path.resolve(target);
}

/// `value` to worker `id`, as bytes.
const sendBytes = (bytes, length, buffers) => native.worker.send(sendId, bytes, length, buffers);
let sendId = 0;
function sendTo(id, value, transfer) {
    sendId = id;
    if (transfer === undefined) {
        if (hooks.marked || !native.worker.sendData(id, value)) serializeFor(value, sendBytes);
        return;
    }
    const { moving, sendWith } = require('web/message');
    sendWith(value, moving(transfer, null), sendBytes);
}

// node:worker_threads' environment data: a worker starts with a copy of it.
const environment = new Map();

/// start(target, { eval, argv, workerData }, handlers) -> { id, threadId }. handlers: online(), message(value),
/// error(err), exit(code).
function startWorker(target, options, handlers) {
    const spec = { argv: (options.argv || []).map(String) };
    if (options.eval) {
        require('internal/code_strings').refuse();
        spec.eval = String(target) || ' ';  // (an empty source is none for the native)
    }
    else if (String(target).startsWith('blob:')) {
        const blob = require('web/blob_urls').lookup(String(target));
        if (blob === undefined) throw new TypeError(`Blob URL is missing: ${target}`);
        spec.eval = Buffer.from(blob._bytes()).toString();
    } else spec.file = scriptPath(target);
    const buffers = [];
    if (options.transferList) spec.data = require('web/message').pack(options.workerData, options.transferList, buffers);
    else if (options.workerData !== undefined) spec.data = serialize(options.workerData, undefined, buffers);
    if (environment.size !== 0) {
        // A first byte of 0 (no version of the format): the environment data follows, then the workerData.
        const env = serialize(environment, undefined, buffers), data = spec.data || serialize(undefined);
        const all = new Uint8Array(5 + env.length + data.length);
        new DataView(all.buffer).setUint32(1, env.length);
        all.set(env, 5);
        all.set(data, 5 + env.length);
        spec.data = all;
    }
    if (buffers.length !== 0) spec.buffers = buffers;
    const [id, threadId] = native.worker.start(spec, (kind, payload, came) => {
        switch (kind) {
            case 0: handlers.online(); break;
            case 1: handlers.message(deserializeFrom(payload, came), lastPorts()); break;  // the bytes are in a buffer the next event overwrites
            case 2: handlers.error(deserializeFrom(payload)); break;
            case 3: handlers.exit(payload); break;
            case 4: handlers.error(new Error(payload)); break;
            case 5: handlers.message(payload, undefined); break;
        }
    });
    return { id, threadId };
}

module.exports = { startWorker, sendTo, serialize, deserialize, environment };
