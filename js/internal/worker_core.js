// Starting a worker (node:worker_threads' Worker and the Web Worker share it): the script's path or source, the
// serialized workerData, and the events the native side sends (natives_worker.cpp).
'use strict';

const path = require('node/path');
const { serialize, deserialize } = require('internal/serialize');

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

/// start(target, { eval, argv, workerData }, handlers) -> { id, threadId }. handlers: online(), message(value),
/// error(err), exit(code).
function startWorker(target, options, handlers) {
    const spec = { argv: (options.argv || []).map(String) };
    if (options.eval) spec.eval = String(target);
    else spec.file = scriptPath(target);
    if (options.workerData !== undefined) spec.data = serialize(options.workerData);
    const [id, threadId] = native.worker.start(spec, (kind, payload) => {
        switch (kind) {
            case 0: handlers.online(); break;
            case 1: handlers.message(deserialize(payload)); break;
            case 2: handlers.error(deserialize(payload)); break;
            case 3: handlers.exit(payload); break;
            case 4: handlers.error(new Error(payload)); break;
        }
    });
    return { id, threadId };
}

module.exports = { startWorker, serialize, deserialize };
