// The WHATWG Streams standard: ReadableStream (default and byte), its readers, WritableStream, TransformStream, the
// queuing strategies, pipeTo, pipeThrough, tee, async iteration, ReadableStream.from, TextEncoderStream and
// TextDecoderStream. The algorithms follow the standard's; names in comments are its abstract operations.
'use strict';

const kState = Symbol('state');

function makeTypeError(m) { return new TypeError(m); }
function resolved(v) { return Promise.resolve(v); }
function rejected(e) { return Promise.reject(e); }
class Deferred {
    constructor() {
        const r = Promise.withResolvers();
        this.promise = r.promise;
        this._resolve = r.resolve;
        this._reject = r.reject;
        this.settled = false;
    }
    resolve(v) { this.settled = true; this._resolve(v); }
    reject(e) { this.settled = true; this._reject(e); }
}
function deferred() { return new Deferred(); }
function markHandled(p) { p.then(undefined, () => {}); return p; }
function invoke(fn, thisArg, a, b) {
    try {
        if (fn === undefined) return Promise.resolve();
        return Promise.resolve(arguments.length === 3 ? fn.call(thisArg, a) : arguments.length === 2 ? fn.call(thisArg) : fn.call(thisArg, a, b));
    } catch (e) { return Promise.reject(e); }
}

// ---- queuing strategies ----
class CountQueuingStrategy {
    constructor({ highWaterMark }) { this._hwm = Number(highWaterMark); }
    get highWaterMark() { return this._hwm; }
    get size() { return () => 1; }
}
class ByteLengthQueuingStrategy {
    constructor({ highWaterMark }) { this._hwm = Number(highWaterMark); }
    get highWaterMark() { return this._hwm; }
    get size() { return (chunk) => chunk.byteLength; }
}
function extractHighWaterMark(strategy, fallback) {
    if (strategy === undefined || strategy.highWaterMark === undefined) return fallback;
    const h = Number(strategy.highWaterMark);
    if (Number.isNaN(h) || h < 0) throw new RangeError('Invalid highWaterMark');
    return h;
}
function extractSize(strategy) {
    if (strategy === undefined || strategy.size === undefined) return () => 1;
    const size = strategy.size;
    if (typeof size !== 'function') throw makeTypeError('size must be a function');
    return (chunk) => size(chunk);
}

// ---- ReadableStream ----
/// Bun's `type: 'direct'`: `pull` runs once, when the stream is first read, and writes to its controller. The stream ends
/// with close(), or when what `pull` returned has settled.
function directSource(source) {
    let started = false, ended = false, size = 0;
    return {
        async pull(c) {
            if (started) return;
            started = true;
            const end = (error) => {
                if (ended) return 0;
                ended = true;
                if (error === undefined) c.close();
                else c.error(error);
                const n = size;
                size = 0;
                return n;
            };
            // (Not awaited here: the stream asks for more only after this returns, and `write` does not wait for that.)
            const written = (async () => source.pull({
                write(chunk) {
                    if (ended) return 0;
                    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) :
                        chunk instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && chunk instanceof SharedArrayBuffer) ? new Uint8Array(chunk).slice() :
                        ArrayBuffer.isView(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice() : null;
                    if (bytes === null) throw Object.assign(new TypeError('write() expects a string, ArrayBufferView, or ArrayBuffer'), { code: 'ERR_INVALID_ARG_TYPE' });
                    if (bytes.length) c.enqueue(bytes);
                    size += bytes.length;
                    return bytes.length;
                },
                flush() { const n = size; size = 0; return n; },
                end: () => end(),
                close: (error) => { end(error); },
                error: (error) => { end(error === undefined ? new TypeError('The stream failed') : error); },
            }))();
            written.then(() => end(), (error) => end(error === undefined ? new TypeError('The stream failed') : error));
        },
        cancel(reason) {
            ended = true;
            return typeof source.cancel === 'function' ? source.cancel(reason) : undefined;
        },
    };
}

class ReadableStream {
    constructor(underlyingSource = undefined, strategy = undefined) {
        this[kState] = 'readable';
        this._reader = undefined;
        this._storedError = undefined;
        this._disturbed = false;
        this._controller = undefined;
        const source = underlyingSource === null || underlyingSource === undefined ? {} : underlyingSource;
        if (source.type === 'bytes') {
            if (strategy && strategy.size !== undefined) throw new RangeError('The size function must not be given for a byte stream');
            setUpByteController(this, source, extractHighWaterMark(strategy, 0));
        } else if (source.type !== undefined) {
            if (source.type !== 'direct') throw makeTypeError(`Invalid type: ${source.type}`);
            setUpDefaultController(this, directSource(source), 0, () => 1);
        } else {
            setUpDefaultController(this, source, extractHighWaterMark(strategy, 1), extractSize(strategy));
        }
    }
    get locked() { return this._reader !== undefined; }
    cancel(reason) {
        if (this.locked) return rejected(makeTypeError('The stream is locked'));
        return readableStreamCancel(this, reason);
    }
    getReader(options) {
        const mode = options && options.mode;
        if (mode === undefined) return new ReadableStreamDefaultReader(this);
        if (String(mode) === 'byob') return new ReadableStreamBYOBReader(this);
        throw makeTypeError(`Invalid mode: ${mode}`);
    }
    pipeThrough(transform, options = {}) {
        if (this.locked) throw makeTypeError('The stream is locked');
        if (transform.writable.locked) throw makeTypeError('The writable side is locked');
        markHandled(pipeTo(this, transform.writable, options));
        return transform.readable;
    }
    pipeTo(dest, options = {}) {
        if (!(dest instanceof WritableStream)) return rejected(makeTypeError('pipeTo needs a WritableStream'));
        if (this.locked) return rejected(makeTypeError('The stream is locked'));
        if (dest.locked) return rejected(makeTypeError('The destination is locked'));
        return pipeTo(this, dest, options);
    }
    tee() { return readableStreamTee(this); }
    values(options) { return readableStreamIterator(this, !!(options && options.preventCancel)); }
    [Symbol.asyncIterator](options) { return this.values(options); }
    static from(asyncIterable) {
        if (asyncIterable instanceof ReadableStream) return asyncIterable;
        let iterator;
        const method = asyncIterable[Symbol.asyncIterator] || asyncIterable[Symbol.iterator];
        if (typeof method !== 'function') throw makeTypeError('ReadableStream.from needs an iterable');
        iterator = method.call(asyncIterable);
        return new ReadableStream({
            async pull(controller) {
                const { value, done } = await iterator.next();
                if (done) controller.close();
                else controller.enqueue(await value);
            },
            async cancel(reason) {
                if (typeof iterator.return === 'function') await iterator.return(reason);
            },
        }, { highWaterMark: 0 });
    }
    get [Symbol.toStringTag]() { return 'ReadableStream'; }
}
// Bun's readers of a whole stream.
const consumer = (read) => function () {
    const refuse = (code, message) => rejected(Object.assign(new TypeError(message), { code }));
    if (!(this instanceof ReadableStream)) return refuse('ERR_INVALID_THIS', 'Value of "this" must be of type ReadableStream');
    if (this.locked && !(this._disturbed && this[kState] === 'closed')) return refuse('ERR_INVALID_STATE', 'Invalid state: ReadableStream is locked');
    if (this._disturbed) return refuse('ERR_INVALID_STATE', 'Invalid state: ReadableStream has already been used');
    return require('bun/extras')[read](this);
};
for (const [name, read] of [['text', 'readableStreamToText'], ['json', 'readableStreamToJSON'], ['bytes', 'readableStreamToBytes'], ['blob', 'readableStreamToBlob']]) {
    const value = consumer(read);
    Object.defineProperty(value, 'name', { value: name });
    Object.defineProperty(ReadableStream.prototype, name, { value, writable: true, enumerable: true, configurable: true });
}

// What Response and the runtime use to read a stream whole.
async function readAll(stream) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const bytes = value instanceof Uint8Array ? value : typeof value === 'string' ? new TextEncoder().encode(value) :
            ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) :
            value instanceof ArrayBuffer ? new Uint8Array(value) : null;
        if (bytes === null) throw makeTypeError('The stream gave a chunk that is not bytes');
        chunks.push(bytes);
        total += bytes.length;
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
}

function readableStreamCancel(stream, reason) {
    stream._disturbed = true;
    if (stream[kState] === 'closed') return resolved(undefined);
    if (stream[kState] === 'errored') return rejected(stream._storedError);
    readableStreamClose(stream);
    const reader = stream._reader;
    if (reader instanceof ReadableStreamBYOBReader) {
        for (const r of reader._readIntoRequests.splice(0)) r.close(undefined);
    }
    return stream._controller._cancel(reason).then(() => undefined);
}
function readableStreamClose(stream) {
    stream[kState] = 'closed';
    const reader = stream._reader;
    if (reader === undefined) return;
    reader._closed.resolve(undefined);
    if (reader instanceof ReadableStreamDefaultReader) {
        for (const r of reader._readRequests.splice(0)) r.close();
    }
}
function readableStreamError(stream, e) {
    stream[kState] = 'errored';
    stream._storedError = e;
    const reader = stream._reader;
    if (reader === undefined) return;
    reader._closed.reject(e);
    markHandled(reader._closed.promise);
    if (reader instanceof ReadableStreamDefaultReader) {
        for (const r of reader._readRequests.splice(0)) r.error(e);
    } else {
        for (const r of reader._readIntoRequests.splice(0)) r.error(e);
    }
}
function readableStreamAddReadRequest(stream, request) { stream._reader._readRequests.push(request); }
function readableStreamFulfillReadRequest(stream, chunk, done) {
    const r = stream._reader._readRequests.shift();
    if (done) r.close();
    else r.chunk(chunk);
}
function readableStreamGetNumReadRequests(stream) { return stream._reader._readRequests.length; }
function readableStreamHasDefaultReader(stream) { return stream._reader instanceof ReadableStreamDefaultReader; }
function readableStreamHasBYOBReader(stream) { return stream._reader instanceof ReadableStreamBYOBReader; }

// ---- readers ----
class ReaderBase {
    _init(stream) {
        if (!(stream instanceof ReadableStream)) throw makeTypeError('The argument must be a ReadableStream');
        if (stream.locked) throw makeTypeError('The stream is locked');
        this._stream = stream;
        stream._reader = this;
        this._closed = deferred();
        if (stream[kState] === 'closed') this._closed.resolve(undefined);
        else if (stream[kState] === 'errored') {
            this._closed.reject(stream._storedError);
            markHandled(this._closed.promise);
        }
    }
    get closed() { return this._closed.promise; }
    cancel(reason) {
        if (this._stream === undefined) return rejected(makeTypeError('The reader is released'));
        return readableStreamCancel(this._stream, reason);
    }
    _release() {
        const stream = this._stream;
        const e = makeTypeError('The reader was released');
        if (!this._closed.settled) this._closed.reject(e);
        else { this._closed = deferred(); this._closed.reject(e); }
        markHandled(this._closed.promise);
        stream._controller._release();
        stream._reader = undefined;
        this._stream = undefined;
        return e;
    }
}

/// A `read` that waits for its chunk.
class ReadRequest {
    constructor() {
        const r = Promise.withResolvers();
        this.promise = r.promise;
        this._resolve = r.resolve;
        this.error = r.reject;
    }
    chunk(value) { this._resolve({ value, done: false }); }
    close() { this._resolve({ value: undefined, done: true }); }
}
class ReadableStreamDefaultReader extends ReaderBase {
    constructor(stream) {
        super();
        this._readRequests = [];
        this._init(stream);
    }
    read() {
        const stream = this._stream;
        if (stream === undefined) return rejected(makeTypeError('The reader is released'));
        const c = stream._controller;
        if (stream[kState] === 'readable' && c instanceof ReadableStreamDefaultController && c._queue.length > 0) {
            stream._disturbed = true;
            return Promise.resolve({ value: c._take(), done: false });
        }
        const request = new ReadRequest();
        readerRead(this, request);
        return request.promise;
    }
    releaseLock() {
        if (this._stream === undefined) return;
        const e = this._release();
        for (const r of this._readRequests.splice(0)) r.error(e);
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamDefaultReader'; }
}
function readerRead(reader, request) {
    const stream = reader._stream;
    stream._disturbed = true;
    if (stream[kState] === 'closed') request.close();
    else if (stream[kState] === 'errored') request.error(stream._storedError);
    else stream._controller._pull(request);
}

class ReadableStreamBYOBReader extends ReaderBase {
    constructor(stream) {
        super();
        if (!(stream._controller instanceof ReadableByteStreamController)) throw makeTypeError('The stream is not a byte stream');
        this._readIntoRequests = [];
        this._init(stream);
    }
    read(view, options) {
        if (!ArrayBuffer.isView(view)) return rejected(makeTypeError('read needs an ArrayBufferView'));
        if (view.byteLength === 0) return rejected(makeTypeError('The view is empty'));
        const stream = this._stream;
        if (stream === undefined) return rejected(makeTypeError('The reader is released'));
        const min = options && options.min !== undefined ? options.min : 1;
        const d = deferred();
        stream._disturbed = true;
        const request = {
            chunk: (value) => d.resolve({ value, done: false }),
            close: (value) => d.resolve({ value, done: true }),
            error: (e) => d.reject(e),
        };
        if (stream[kState] === 'errored') request.error(stream._storedError);
        else stream._controller._pullInto(view, min, request);
        return d.promise;
    }
    releaseLock() {
        if (this._stream === undefined) return;
        const e = this._release();
        for (const r of this._readIntoRequests.splice(0)) r.error(e);
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamBYOBReader'; }
}

// ---- the default controller ----
class ReadableStreamDefaultController {
    constructor(key) { if (key !== kCreate) throw makeTypeError('Illegal constructor'); }
    get desiredSize() { return defaultDesiredSize(this); }
    close() {
        if (!canCloseOrEnqueue(this)) throw makeTypeError('The stream cannot be closed');
        this._closeRequested = true;
        if (this._queue.length === 0) {
            clearAlgorithms(this);
            readableStreamClose(this._stream);
        }
    }
    enqueue(chunk) {
        if (!canCloseOrEnqueue(this)) throw makeTypeError('The stream cannot take more chunks');
        const stream = this._stream;
        if (stream.locked && readableStreamHasDefaultReader(stream) && readableStreamGetNumReadRequests(stream) > 0) {
            readableStreamFulfillReadRequest(stream, chunk, false);
        } else {
            let size;
            try { size = this._size(chunk); } catch (e) { controllerError(this, e); throw e; }
            if (!(size >= 0) || size === Infinity) {
                const e = new RangeError('The size of a chunk must be a finite number');
                controllerError(this, e);
                throw e;
            }
            this._queue.push({ value: chunk, size });
            this._queueTotal += size;
        }
        callPullIfNeeded(this);
    }
    error(e) { controllerError(this, e); }
    _cancel(reason) {
        this._queue = [];
        this._queueTotal = 0;
        const r = this._cancelAlgorithm(reason);
        clearAlgorithms(this);
        return r;
    }
    /// The first chunk of the queue, which has one.
    _take() {
        const { value, size } = this._queue.shift();
        this._queueTotal -= size;
        if (this._closeRequested && this._queue.length === 0) {
            clearAlgorithms(this);
            readableStreamClose(this._stream);
        } else {
            callPullIfNeeded(this);
        }
        return value;
    }
    _pull(request) {
        if (this._queue.length > 0) {
            request.chunk(this._take());
        } else {
            readableStreamAddReadRequest(this._stream, request);
            callPullIfNeeded(this);
        }
    }
    _release() {}
    get [Symbol.toStringTag]() { return 'ReadableStreamDefaultController'; }
}
const kCreate = Symbol('create');

function defaultDesiredSize(c) {
    const state = c._stream[kState];
    if (state === 'errored') return null;
    if (state === 'closed') return 0;
    return c._strategyHWM - c._queueTotal;
}
function canCloseOrEnqueue(c) { return !c._closeRequested && c._stream[kState] === 'readable'; }
function shouldCallPull(c) {
    if (c instanceof ReadableByteStreamController) return byteShouldCallPull(c);
    const stream = c._stream;
    if (!canCloseOrEnqueue(c) || !c._started) return false;
    if (stream.locked && readableStreamHasDefaultReader(stream) && readableStreamGetNumReadRequests(stream) > 0) return true;
    return defaultDesiredSize(c) > 0;
}
function callPullIfNeeded(c) {
    if (!shouldCallPull(c)) return;
    if (c._pulling) { c._pullAgain = true; return; }
    c._pulling = true;
    if (c._pulled === null) {
        c._pulled = () => {
            c._pulling = false;
            if (c._pullAgain) {
                c._pullAgain = false;
                callPullIfNeeded(c);
            }
        };
        c._pullFailed = (e) => controllerError(c, e);
    }
    c._pullAlgorithm().then(c._pulled, c._pullFailed);
}
function clearAlgorithms(c) {
    c._pullAlgorithm = () => resolved(undefined);
    c._cancelAlgorithm = () => resolved(undefined);
    c._size = () => 1;
}
function controllerError(c, e) {
    const stream = c._stream;
    if (stream[kState] !== 'readable') return;
    c._queue = [];
    c._queueTotal = 0;
    clearAlgorithms(c);
    readableStreamError(stream, e);
}
function setUpDefaultController(stream, source, hwm, size) {
    const c = new ReadableStreamDefaultController(kCreate);
    c._stream = stream;
    c._pulled = c._pullFailed = null;  // what follows a pull, made at the first
    c._queue = [];
    c._queueTotal = 0;
    c._started = c._closeRequested = c._pullAgain = c._pulling = false;
    c._strategyHWM = hwm;
    c._size = size;
    c._pullAlgorithm = () => invoke(source.pull, source, c);
    c._cancelAlgorithm = (reason) => invoke(source.cancel, source, reason);
    stream._controller = c;
    let startResult;
    try { startResult = source.start === undefined ? undefined : source.start.call(source, c); } catch (e) { throw e; }
    Promise.resolve(startResult).then(() => {
        c._started = true;
        callPullIfNeeded(c);
    }, (e) => controllerError(c, e));
}

// ---- the byte controller (pull-into requests filled from the queue; no zero-copy across views) ----
class ReadableByteStreamController {
    constructor(key) { if (key !== kCreate) throw makeTypeError('Illegal constructor'); }
    get byobRequest() {
        if (this._byobRequest === null && this._pendingPullIntos.length > 0) {
            const p = this._pendingPullIntos[0];
            const view = new Uint8Array(p.buffer, p.byteOffset + p.bytesFilled, p.byteLength - p.bytesFilled);
            this._byobRequest = new ReadableStreamBYOBRequest(this, view);
        }
        return this._byobRequest;
    }
    get desiredSize() { return defaultDesiredSize(this); }
    close() {
        if (this._closeRequested || this._stream[kState] !== 'readable') throw makeTypeError('The stream cannot be closed');
        if (this._queueTotal > 0) { this._closeRequested = true; return; }
        if (this._pendingPullIntos.length > 0 && this._pendingPullIntos[0].bytesFilled % this._pendingPullIntos[0].elementSize !== 0) {
            const e = makeTypeError('A partial element is left');
            byteControllerError(this, e);
            throw e;
        }
        clearAlgorithms(this);
        readableStreamClose(this._stream);
        for (const p of this._pendingPullIntos.splice(0)) p.request.close(viewOf(p, true));
    }
    enqueue(chunk) {
        if (!ArrayBuffer.isView(chunk)) throw makeTypeError('enqueue needs an ArrayBufferView');
        if (chunk.byteLength === 0) throw makeTypeError('The chunk is empty');
        if (this._closeRequested || this._stream[kState] !== 'readable') throw makeTypeError('The stream cannot take more chunks');
        this._byobRequest = null;
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        const stream = this._stream;
        if (readableStreamHasDefaultReader(stream) && readableStreamGetNumReadRequests(stream) > 0 && this._queue.length === 0) {
            readableStreamFulfillReadRequest(stream, copy, false);
        } else {
            this._queue.push(copy);
            this._queueTotal += copy.byteLength;
            if (readableStreamHasBYOBReader(stream)) fillPullIntos(this);
            else if (readableStreamHasDefaultReader(stream)) {
                while (this._queue.length && readableStreamGetNumReadRequests(stream) > 0) {
                    const c = this._queue.shift();
                    this._queueTotal -= c.byteLength;
                    readableStreamFulfillReadRequest(stream, c, false);
                }
            }
        }
        callPullIfNeeded(this);
    }
    error(e) { byteControllerError(this, e); }
    _cancel(reason) {
        this._queue = [];
        this._queueTotal = 0;
        this._pendingPullIntos = [];
        const r = this._cancelAlgorithm(reason);
        clearAlgorithms(this);
        return r;
    }
    _pull(request) {
        const stream = this._stream;
        if (this._queueTotal > 0) {
            const c = this._queue.shift();
            this._queueTotal -= c.byteLength;
            if (this._queueTotal === 0 && this._closeRequested) {
                clearAlgorithms(this);
                readableStreamClose(stream);
            } else callPullIfNeeded(this);
            request.chunk(c);
            return;
        }
        if (this._autoAllocateChunkSize !== undefined) {
            const buffer = new ArrayBuffer(this._autoAllocateChunkSize);
            this._pendingPullIntos.push({ buffer, byteOffset: 0, byteLength: buffer.byteLength, bytesFilled: 0, minimumFill: 1, elementSize: 1, ctor: Uint8Array, readerType: 'default', request });
        } else {
            readableStreamAddReadRequest(stream, request);
        }
        callPullIfNeeded(this);
    }
    _pullInto(view, min, request) {
        const elementSize = view.BYTES_PER_ELEMENT || 1;
        const p = {
            buffer: view.buffer, byteOffset: view.byteOffset, byteLength: view.byteLength, bytesFilled: 0,
            minimumFill: min * elementSize, elementSize, ctor: view.constructor, readerType: 'byob', request,
        };
        const stream = this._stream;
        stream._reader._readIntoRequests.push(request);
        this._pendingPullIntos.push(p);
        if (stream[kState] === 'closed') {
            this._pendingPullIntos.pop();
            stream._reader._readIntoRequests.pop();
            request.close(new p.ctor(p.buffer, p.byteOffset, 0));
            return;
        }
        fillPullIntos(this);
        callPullIfNeeded(this);
    }
    _release() {
        if (this._pendingPullIntos.length > 0) this._pendingPullIntos = [this._pendingPullIntos[0]];
    }
    get [Symbol.toStringTag]() { return 'ReadableByteStreamController'; }
}

function viewOf(p, done) {
    return new p.ctor(p.buffer, p.byteOffset, Math.floor(p.bytesFilled / p.elementSize) * (done ? 1 : 1));
}

/// Move queued bytes into the pending pull-into requests, and answer the ones that are full enough.
function fillPullIntos(c) {
    const stream = c._stream;
    while (c._pendingPullIntos.length > 0) {
        const p = c._pendingPullIntos[0];
        while (c._queue.length > 0 && p.bytesFilled < p.byteLength) {
            const chunk = c._queue[0];
            const n = Math.min(chunk.byteLength, p.byteLength - p.bytesFilled);
            new Uint8Array(p.buffer, p.byteOffset + p.bytesFilled, n).set(chunk.subarray(0, n));
            p.bytesFilled += n;
            c._queueTotal -= n;
            if (n === chunk.byteLength) c._queue.shift();
            else c._queue[0] = chunk.subarray(n);
        }
        if (p.bytesFilled < p.minimumFill) break;
        c._pendingPullIntos.shift();
        c._byobRequest = null;
        const filled = p.bytesFilled - (p.bytesFilled % p.elementSize);
        const view = new p.ctor(p.buffer, p.byteOffset, filled / p.elementSize);
        if (p.readerType === 'byob') {
            const i = stream._reader._readIntoRequests.indexOf(p.request);
            if (i >= 0) stream._reader._readIntoRequests.splice(i, 1);
        }
        p.request.chunk(view);
    }
    if (c._queueTotal === 0 && c._closeRequested && stream[kState] === 'readable') {
        clearAlgorithms(c);
        readableStreamClose(stream);
    }
}

function byteControllerError(c, e) {
    const stream = c._stream;
    if (stream[kState] !== 'readable') return;
    c._pendingPullIntos = [];
    c._queue = [];
    c._queueTotal = 0;
    clearAlgorithms(c);
    readableStreamError(stream, e);
}

class ReadableStreamBYOBRequest {
    constructor(controller, view) { this._controller = controller; this._view = view; }
    get view() { return this._view; }
    respond(bytesWritten) {
        const c = this._controller;
        if (c === undefined) throw makeTypeError('The request was answered');
        const p = c._pendingPullIntos[0];
        if (bytesWritten > this._view.byteLength) throw new RangeError('bytesWritten is too large');
        p.bytesFilled += bytesWritten;
        this._controller = undefined;
        c._byobRequest = null;
        if (c._stream[kState] === 'closed') {
            c._pendingPullIntos.shift();
            p.request.close(viewOf(p, true));
            return;
        }
        if (p.bytesFilled >= p.minimumFill || p.readerType === 'default') {
            c._pendingPullIntos.shift();
            const view = viewOf(p, false);
            const stream = c._stream;
            if (p.readerType === 'byob') {
                const i = stream._reader._readIntoRequests.indexOf(p.request);
                if (i >= 0) stream._reader._readIntoRequests.splice(i, 1);
            }
            p.request.chunk(p.readerType === 'default' ? new Uint8Array(p.buffer, p.byteOffset, p.bytesFilled) : view);
        }
        callPullIfNeeded(c);
    }
    respondWithNewView(view) {
        const c = this._controller;
        if (c === undefined) throw makeTypeError('The request was answered');
        const p = c._pendingPullIntos[0];
        new Uint8Array(p.buffer, p.byteOffset + p.bytesFilled, view.byteLength).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        this.respond(view.byteLength);
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamBYOBRequest'; }
}

function setUpByteController(stream, source, hwm) {
    const c = new ReadableByteStreamController(kCreate);
    c._stream = stream;
    c._queue = [];
    c._queueTotal = 0;
    c._pendingPullIntos = [];
    c._byobRequest = null;
    c._pulled = c._pullFailed = null;
    c._started = c._closeRequested = c._pullAgain = c._pulling = false;
    c._strategyHWM = hwm;
    c._autoAllocateChunkSize = source.autoAllocateChunkSize;
    if (c._autoAllocateChunkSize !== undefined && !(Number.isInteger(c._autoAllocateChunkSize) && c._autoAllocateChunkSize > 0))
        throw makeTypeError('autoAllocateChunkSize must be a positive integer');
    c._pullAlgorithm = () => invoke(source.pull, source, c);
    c._cancelAlgorithm = (reason) => invoke(source.cancel, source, reason);
    stream._controller = c;
    const startResult = source.start === undefined ? undefined : source.start.call(source, c);
    Promise.resolve(startResult).then(() => {
        c._started = true;
        callPullIfNeeded(c);
    }, (e) => byteControllerError(c, e));
}
// shouldCallPull for the byte controller looks at pending pull-intos too.
const defaultShouldCallPull = shouldCallPull;
function byteShouldCallPull(c) {
    const stream = c._stream;
    if (stream[kState] !== 'readable' || c._closeRequested || !c._started) return false;
    if (readableStreamHasDefaultReader(stream) && readableStreamGetNumReadRequests(stream) > 0) return true;
    if (readableStreamHasBYOBReader(stream) && stream._reader._readIntoRequests.length > 0) return true;
    if (c._pendingPullIntos.length > 0) return true;
    return defaultDesiredSize(c) > 0;
}
void defaultShouldCallPull;

// ---- tee and iteration ----
function readableStreamTee(stream) {
    const reader = stream.getReader();
    let reading = false, readAgain = false, canceled1 = false, canceled2 = false, reason1, reason2;
    let branch1, branch2;
    const cancelPromise = deferred();
    const pull = () => {
        if (reading) { readAgain = true; return resolved(undefined); }
        reading = true;
        reader.read().then(({ value, done }) => {
            if (done) {
                reading = false;
                if (!canceled1) branch1._controller.close();
                if (!canceled2) branch2._controller.close();
                if (!canceled1 || !canceled2) cancelPromise.resolve(undefined);
                return;
            }
            queueMicrotask(() => {
                readAgain = false;
                let v2 = value;
                if (!canceled1 && !canceled2 && value !== null && typeof value === 'object' && ArrayBuffer.isView(value)) {
                    v2 = new value.constructor(value);
                }
                if (!canceled1) branch1._controller.enqueue(value);
                if (!canceled2) branch2._controller.enqueue(v2);
                reading = false;
                if (readAgain) pull();
            });
        }, (e) => {
            reading = false;
            controllerError(branch1._controller, e);
            controllerError(branch2._controller, e);
            cancelPromise.resolve(undefined);
        });
        return resolved(undefined);
    };
    const cancel = (which) => (reason) => {
        if (which === 1) { canceled1 = true; reason1 = reason; } else { canceled2 = true; reason2 = reason; }
        if (canceled1 && canceled2) cancelPromise.resolve(readableStreamCancel(stream, [reason1, reason2]));
        return cancelPromise.promise;
    };
    branch1 = new ReadableStream({ pull, cancel: cancel(1) });
    branch2 = new ReadableStream({ pull, cancel: cancel(2) });
    reader.closed.then(undefined, (e) => {
        controllerError(branch1._controller, e);
        controllerError(branch2._controller, e);
        cancelPromise.resolve(undefined);
    });
    return [branch1, branch2];
}

const asyncIteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf(async function* () {}).prototype);
function readableStreamIterator(stream, preventCancel) {
    const reader = stream.getReader();
    let ongoing = null;
    let finished = false;
    const it = Object.create(asyncIteratorPrototype);
    const nextSteps = () => {
        if (finished) return resolved({ value: undefined, done: true });
        return reader.read().then((r) => {
            if (r.done) {
                finished = true;
                reader.releaseLock();
            }
            return r;
        }, (e) => {
            finished = true;
            reader.releaseLock();
            throw e;
        });
    };
    it.next = function next() {
        ongoing = ongoing ? ongoing.then(nextSteps, nextSteps) : nextSteps();
        return ongoing;
    };
    it.return = function ret(value) {
        const steps = () => {
            if (finished) return { value, done: true };
            finished = true;
            if (!preventCancel) {
                const r = reader.cancel(value);
                reader.releaseLock();
                return r.then(() => ({ value, done: true }));
            }
            reader.releaseLock();
            return { value, done: true };
        };
        ongoing = ongoing ? ongoing.then(steps, steps) : Promise.resolve(steps());
        return ongoing;
    };
    it[Symbol.asyncIterator] = function () { return this; };
    return it;
}

// ---- WritableStream ----
class WritableStream {
    constructor(underlyingSink = undefined, strategy = undefined) {
        const sink = underlyingSink === null || underlyingSink === undefined ? {} : underlyingSink;
        if (sink.type !== undefined) throw new RangeError('Invalid type');
        this[kState] = 'writable';
        this._storedError = undefined;
        this._writer = undefined;
        this._inFlightWriteRequest = undefined;
        this._closeRequest = undefined;
        this._inFlightCloseRequest = undefined;
        this._pendingAbortRequest = undefined;
        this._writeRequests = [];
        this._backpressure = false;
        setUpWritableController(this, sink, extractHighWaterMark(strategy, 1), extractSize(strategy));
    }
    get locked() { return this._writer !== undefined; }
    abort(reason) {
        if (this.locked) return rejected(makeTypeError('The stream is locked'));
        return writableStreamAbort(this, reason);
    }
    close() {
        if (this.locked) return rejected(makeTypeError('The stream is locked'));
        if (writableCloseQueuedOrInFlight(this)) return rejected(makeTypeError('The stream is closing'));
        return writableStreamClose(this);
    }
    getWriter() { return new WritableStreamDefaultWriter(this); }
    get [Symbol.toStringTag]() { return 'WritableStream'; }
}

function writableCloseQueuedOrInFlight(s) { return s._closeRequest !== undefined || s._inFlightCloseRequest !== undefined; }
function writableHasOperationInFlight(s) { return s._inFlightWriteRequest !== undefined || s._inFlightCloseRequest !== undefined; }

function writableStreamAbort(stream, reason) {
    if (stream[kState] === 'closed' || stream[kState] === 'errored') return resolved(undefined);
    stream._controller._abortController.abort(reason);
    const state = stream[kState];
    if (state === 'closed' || state === 'errored') return resolved(undefined);
    if (stream._pendingAbortRequest !== undefined) return stream._pendingAbortRequest.promise;
    let wasAlreadyErroring = false;
    if (state === 'erroring') { wasAlreadyErroring = true; reason = undefined; }
    const d = deferred();
    stream._pendingAbortRequest = { promise: d.promise, resolve: (v) => d.resolve(v), reject: (e) => d.reject(e), reason, wasAlreadyErroring };
    if (!wasAlreadyErroring) writableStreamStartErroring(stream, reason);
    return d.promise;
}
function writableStreamClose(stream) {
    const state = stream[kState];
    if (state === 'closed' || state === 'errored') return rejected(makeTypeError('The stream is closed or errored'));
    const d = deferred();
    stream._closeRequest = d;
    const writer = stream._writer;
    if (writer !== undefined && stream._backpressure && state === 'writable') writer._ready.resolve(undefined);
    const c = stream._controller;
    c._queue.push({ close: true, size: 0 });
    writableAdvanceQueueIfNeeded(c);
    return d.promise;
}
function writableStreamStartErroring(stream, reason) {
    const c = stream._controller;
    stream[kState] = 'erroring';
    stream._storedError = reason;
    const writer = stream._writer;
    if (writer !== undefined) writerEnsureReadyRejected(writer, reason);
    if (!writableHasOperationInFlight(stream) && c._started) writableStreamFinishErroring(stream);
}
function writableStreamFinishErroring(stream) {
    stream[kState] = 'errored';
    stream._controller._queue = [];
    stream._controller._queueTotal = 0;
    const storedError = stream._storedError;
    for (const r of stream._writeRequests.splice(0)) r.reject(storedError);
    if (stream._pendingAbortRequest === undefined) { writableRejectCloseAndClosed(stream); return; }
    const abortRequest = stream._pendingAbortRequest;
    stream._pendingAbortRequest = undefined;
    if (abortRequest.wasAlreadyErroring) {
        abortRequest.reject(storedError);
        writableRejectCloseAndClosed(stream);
        return;
    }
    stream._controller._abortAlgorithm(abortRequest.reason).then(() => {
        abortRequest.resolve(undefined);
        writableRejectCloseAndClosed(stream);
    }, (e) => {
        abortRequest.reject(e);
        writableRejectCloseAndClosed(stream);
    });
}
function writableRejectCloseAndClosed(stream) {
    if (stream._closeRequest !== undefined) {
        stream._closeRequest.reject(stream._storedError);
        stream._closeRequest = undefined;
    }
    const writer = stream._writer;
    if (writer !== undefined) {
        writer._closed.reject(stream._storedError);
        markHandled(writer._closed.promise);
    }
}
function writableStreamDealWithRejection(stream, error) {
    if (stream[kState] === 'writable') { writableStreamStartErroring(stream, error); return; }
    writableStreamFinishErroring(stream);
}
function writableUpdateBackpressure(stream, backpressure) {
    const writer = stream._writer;
    if (writer !== undefined && backpressure !== stream._backpressure) {
        if (backpressure) writer._ready = deferred();
        else writer._ready.resolve(undefined);
    }
    stream._backpressure = backpressure;
}

class WritableStreamDefaultWriter {
    constructor(stream) {
        if (!(stream instanceof WritableStream)) throw makeTypeError('The argument must be a WritableStream');
        if (stream.locked) throw makeTypeError('The stream is locked');
        this._stream = stream;
        stream._writer = this;
        const state = stream[kState];
        this._ready = deferred();
        this._closed = deferred();
        if (state === 'writable') {
            if (writableCloseQueuedOrInFlight(stream) || !stream._backpressure) this._ready.resolve(undefined);
        } else if (state === 'erroring') {
            this._ready.reject(stream._storedError);
            markHandled(this._ready.promise);
        } else if (state === 'closed') {
            this._ready.resolve(undefined);
            this._closed.resolve(undefined);
        } else {
            this._ready.reject(stream._storedError);
            markHandled(this._ready.promise);
            this._closed.reject(stream._storedError);
            markHandled(this._closed.promise);
        }
    }
    get closed() { return this._closed.promise; }
    get ready() { return this._ready.promise; }
    get desiredSize() {
        if (this._stream === undefined) throw makeTypeError('The writer is released');
        const state = this._stream[kState];
        if (state === 'errored' || state === 'erroring') return null;
        if (state === 'closed') return 0;
        const c = this._stream._controller;
        return c._strategyHWM - c._queueTotal;
    }
    abort(reason) {
        if (this._stream === undefined) return rejected(makeTypeError('The writer is released'));
        return writableStreamAbort(this._stream, reason);
    }
    close() {
        const stream = this._stream;
        if (stream === undefined) return rejected(makeTypeError('The writer is released'));
        if (writableCloseQueuedOrInFlight(stream)) return rejected(makeTypeError('The stream is closing'));
        return writableStreamClose(stream);
    }
    releaseLock() {
        const stream = this._stream;
        if (stream === undefined) return;
        const e = makeTypeError('The writer was released');
        writerEnsureReadyRejected(this, e);
        if (!this._closed.settled) this._closed.reject(e);
        else { this._closed = deferred(); this._closed.reject(e); }
        markHandled(this._closed.promise);
        stream._writer = undefined;
        this._stream = undefined;
    }
    write(chunk) {
        const stream = this._stream;
        if (stream === undefined) return rejected(makeTypeError('The writer is released'));
        const c = stream._controller;
        let size;
        try { size = c._size(chunk); } catch (e) { writableControllerErrorIfNeeded(c, e); return rejected(e); }
        const state = stream[kState];
        if (state === 'errored' || state === 'erroring') return rejected(stream._storedError);
        if (writableCloseQueuedOrInFlight(stream) || state === 'closed') return rejected(makeTypeError('The stream is closing or closed'));
        const d = deferred();
        stream._writeRequests.push(d);
        c._queue.push({ value: chunk, size });
        c._queueTotal += size;
        if (!writableCloseQueuedOrInFlight(stream) && stream[kState] === 'writable')
            writableUpdateBackpressure(stream, c._strategyHWM - c._queueTotal <= 0);
        writableAdvanceQueueIfNeeded(c);
        return d.promise;
    }
    get [Symbol.toStringTag]() { return 'WritableStreamDefaultWriter'; }
}
function writerEnsureReadyRejected(writer, error) {
    if (!writer._ready.settled) {
        writer._ready.reject(error);
        markHandled(writer._ready.promise);
    } else {
        const d = deferred();
        d.reject(error);
        markHandled(d.promise);
        writer._ready = d;
    }
}

class WritableStreamDefaultController {
    constructor(key) { if (key !== kCreate) throw makeTypeError('Illegal constructor'); }
    get signal() { return this._abortController.signal; }
    error(e) {
        if (this._stream[kState] !== 'writable') return;
        writableControllerError(this, e);
    }
    get [Symbol.toStringTag]() { return 'WritableStreamDefaultController'; }
}
function setUpWritableController(stream, sink, hwm, size) {
    const c = new WritableStreamDefaultController(kCreate);
    c._stream = stream;
    c._queue = [];
    c._queueTotal = 0;
    c._started = false;
    c._strategyHWM = hwm;
    c._size = size;
    c._abortController = new (require('web/events').AbortController)();
    c._writeAlgorithm = (chunk) => invoke(sink.write, sink, chunk, c);
    c._closeAlgorithm = () => invoke(sink.close, sink);
    c._abortAlgorithm = (reason) => invoke(sink.abort, sink, reason);
    stream._controller = c;
    writableUpdateBackpressure(stream, hwm - 0 <= 0);
    const startResult = sink.start === undefined ? undefined : sink.start.call(sink, c);
    Promise.resolve(startResult).then(() => {
        c._started = true;
        writableAdvanceQueueIfNeeded(c);
    }, (e) => {
        c._started = true;
        writableStreamDealWithRejection(stream, e);
    });
}
function writableClearAlgorithms(c) {
    c._writeAlgorithm = c._closeAlgorithm = c._abortAlgorithm = () => resolved(undefined);
    c._size = () => 1;
}
function writableControllerError(c, e) {
    const stream = c._stream;
    writableClearAlgorithms(c);
    writableStreamStartErroring(stream, e);
}
function writableControllerErrorIfNeeded(c, e) { if (c._stream[kState] === 'writable') writableControllerError(c, e); }
function writableAdvanceQueueIfNeeded(c) {
    const stream = c._stream;
    if (!c._started || stream._inFlightWriteRequest !== undefined) return;
    const state = stream[kState];
    if (state === 'erroring') { writableStreamFinishErroring(stream); return; }
    if (c._queue.length === 0) return;
    const head = c._queue[0];
    if (head.close) {
        c._queue.shift();
        stream._inFlightCloseRequest = stream._closeRequest;
        stream._closeRequest = undefined;
        const p = c._closeAlgorithm();
        writableClearAlgorithms(c);
        p.then(() => {
            stream._inFlightCloseRequest.resolve(undefined);
            stream._inFlightCloseRequest = undefined;
            if (stream[kState] === 'erroring') {
                stream._storedError = undefined;
                if (stream._pendingAbortRequest !== undefined) {
                    stream._pendingAbortRequest.resolve(undefined);
                    stream._pendingAbortRequest = undefined;
                }
            }
            stream[kState] = 'closed';
            if (stream._writer !== undefined) stream._writer._closed.resolve(undefined);
        }, (e) => {
            stream._inFlightCloseRequest.reject(e);
            stream._inFlightCloseRequest = undefined;
            if (stream._pendingAbortRequest !== undefined) {
                stream._pendingAbortRequest.reject(e);
                stream._pendingAbortRequest = undefined;
            }
            writableStreamDealWithRejection(stream, e);
        });
        return;
    }
    stream._inFlightWriteRequest = stream._writeRequests.shift();
    c._writeAlgorithm(head.value).then(() => {
        stream._inFlightWriteRequest.resolve(undefined);
        stream._inFlightWriteRequest = undefined;
        c._queue.shift();
        c._queueTotal -= head.size;
        if (!writableCloseQueuedOrInFlight(stream) && stream[kState] === 'writable')
            writableUpdateBackpressure(stream, c._strategyHWM - c._queueTotal <= 0);
        writableAdvanceQueueIfNeeded(c);
    }, (e) => {
        stream._inFlightWriteRequest.reject(e);
        stream._inFlightWriteRequest = undefined;
        if (stream[kState] === 'writable') writableClearAlgorithms(c);
        writableStreamDealWithRejection(stream, e);
    });
}

// ---- pipeTo ----
function pipeTo(source, dest, { preventClose = false, preventAbort = false, preventCancel = false, signal } = {}) {
    const reader = source.getReader();
    const writer = dest.getWriter();
    source._disturbed = true;
    let shuttingDown = false;
    let finalized = false;
    let currentWrite = resolved(undefined);
    const d = deferred();
    const finalize = (isError, error) => {
        finalized = true;
        writer.releaseLock();
        reader.releaseLock();
        if (signal) signal.removeEventListener('abort', abortAlgorithm);
        if (isError) d.reject(error);
        else d.resolve(undefined);
    };
    const shutdown = (action, isError, error) => {
        if (shuttingDown) return;
        shuttingDown = true;
        const waitWrites = () => {
            const w = currentWrite;
            return w.then(() => (w !== currentWrite ? waitWrites() : undefined), () => (w !== currentWrite ? waitWrites() : undefined));
        };
        const go = () => {
            if (!action) return finalize(isError, error);
            action().then(() => finalize(isError, error), (e) => finalize(true, e));
        };
        if (dest[kState] === 'writable' && !writableCloseQueuedOrInFlight(dest)) waitWrites().then(go);
        else go();
    };
    const abortAlgorithm = () => {
        const error = signal.reason !== undefined ? signal.reason : new (require('web/events').DOMException)('The operation was aborted', 'AbortError');
        const actions = [];
        if (!preventAbort) actions.push(() => (dest[kState] === 'writable' ? writableStreamAbort(dest, error) : resolved(undefined)));
        if (!preventCancel) actions.push(() => (source[kState] === 'readable' ? readableStreamCancel(source, error) : resolved(undefined)));
        shutdown(() => Promise.all(actions.map((a) => a())), true, error);
    };
    if (signal) {
        if (signal.aborted) { abortAlgorithm(); return d.promise; }
        signal.addEventListener('abort', abortAlgorithm, { once: true });
    }
    // Errors and closings, as they happen.
    const onSourceError = (e) => {
        if (!preventAbort) shutdown(() => writableStreamAbort(dest, e), true, e);
        else shutdown(null, true, e);
    };
    const onDestError = (e) => {
        if (!preventCancel) shutdown(() => readableStreamCancel(source, e), true, e);
        else shutdown(null, true, e);
    };
    const onSourceClosed = () => {
        if (!preventClose) shutdown(() => {
            const w = dest._writer;
            return w ? w.close() : writableStreamClose(dest);
        }, false);
        else shutdown(null, false);
    };
    if (source[kState] === 'errored') onSourceError(source._storedError);
    else if (dest[kState] === 'errored' || dest[kState] === 'erroring') onDestError(dest._storedError);
    else if (source[kState] === 'closed') onSourceClosed();
    else if (writableCloseQueuedOrInFlight(dest) || dest[kState] === 'closed') {
        const e = makeTypeError('The destination is closed');
        if (!preventCancel) shutdown(() => readableStreamCancel(source, e), true, e);
        else shutdown(null, true, e);
    }
    reader.closed.then(() => { if (!shuttingDown) onSourceClosed(); }, (e) => { if (!shuttingDown) onSourceError(e); });
    writer.closed.then(() => {}, (e) => { if (!shuttingDown) onDestError(e); });
    const loop = () => {
        if (shuttingDown) return;
        writer.ready.then(() => {
            if (shuttingDown) return;
            reader.read().then(({ value, done }) => {
                // (The chunk that closes the source is read after the shutdown began: it is written, and the shutdown waits.)
                if (done || finalized) return;
                currentWrite = writer.write(value);
                markHandled(currentWrite);
                loop();
            }, () => {});
        }, () => {});
    };
    if (!shuttingDown) loop();
    return d.promise;
}

// ---- TransformStream ----
class TransformStream {
    constructor(transformer = undefined, writableStrategy = undefined, readableStrategy = undefined) {
        const t = transformer === null || transformer === undefined ? {} : transformer;
        if (t.readableType !== undefined || t.writableType !== undefined) throw new RangeError('Invalid type');
        const readableHWM = extractHighWaterMark(readableStrategy, 0);
        const readableSize = extractSize(readableStrategy);
        const writableHWM = extractHighWaterMark(writableStrategy, 1);
        const writableSize = extractSize(writableStrategy);
        const startPromise = deferred();
        const controller = new TransformStreamDefaultController(kCreate);
        controller._stream = this;
        this._controller = controller;
        this._backpressure = undefined;
        this._backpressureChange = undefined;
        controller._transformAlgorithm = t.transform === undefined
            ? (chunk) => { try { controller.enqueue(chunk); return resolved(undefined); } catch (e) { return rejected(e); } }
            : (chunk) => invoke(t.transform, t, chunk, controller);
        controller._flushAlgorithm = () => invoke(t.flush, t, controller);
        controller._cancelAlgorithm = (reason) => invoke(t.cancel, t, reason);
        this._writable = new WritableStream({
            start: () => startPromise.promise,
            write: (chunk) => {
                if (this._backpressure) {
                    return this._backpressureChange.promise.then(() => {
                        const ws = this._writable;
                        if (ws[kState] === 'erroring') throw ws._storedError;
                        return controller._transformAlgorithm(chunk).then(undefined, (e) => { transformError(this, e); throw e; });
                    });
                }
                return controller._transformAlgorithm(chunk).then(undefined, (e) => { transformError(this, e); throw e; });
            },
            close: () => {
                const r = this._readable;
                return controller._flushAlgorithm().then(() => {
                    if (r[kState] === 'errored') throw r._storedError;
                    if (canCloseOrEnqueue(r._controller)) r._controller.close();
                }, (e) => { transformError(this, e); throw r._storedError; });
            },
            abort: (reason) => {
                transformError(this, reason);
                return controller._cancelAlgorithm(reason);
            },
        }, { highWaterMark: writableHWM, size: writableSize });
        this._readable = new ReadableStream({
            start: () => startPromise.promise,
            pull: () => {
                setBackpressure(this, false);
                return this._backpressureChange.promise;
            },
            cancel: (reason) => {
                const ws = this._writable;
                if (ws[kState] === 'writable') writableControllerErrorIfNeeded(ws._controller, reason);
                if (this._backpressure) setBackpressure(this, false);
                return controller._cancelAlgorithm(reason);
            },
        }, { highWaterMark: readableHWM, size: readableSize });
        setBackpressure(this, true);
        const startResult = t.start === undefined ? undefined : t.start.call(t, controller);
        startPromise.resolve(startResult);
    }
    get readable() { return this._readable; }
    get writable() { return this._writable; }
    get [Symbol.toStringTag]() { return 'TransformStream'; }
}
function setBackpressure(ts, backpressure) {
    if (ts._backpressureChange !== undefined) ts._backpressureChange.resolve(undefined);
    ts._backpressureChange = deferred();
    ts._backpressure = backpressure;
}
function transformError(ts, e) {
    controllerError(ts._readable._controller, e);
    const ws = ts._writable;
    writableControllerErrorIfNeeded(ws._controller, e);
    if (ts._backpressure) setBackpressure(ts, false);
}
class TransformStreamDefaultController {
    constructor(key) { if (key !== kCreate) throw makeTypeError('Illegal constructor'); }
    get desiredSize() { return defaultDesiredSize(this._stream._readable._controller); }
    enqueue(chunk) {
        const ts = this._stream;
        const rc = ts._readable._controller;
        if (!canCloseOrEnqueue(rc)) throw makeTypeError('The readable side cannot take more chunks');
        try { rc.enqueue(chunk); } catch (e) { transformError(ts, e); throw ts._readable._storedError; }
        const backpressure = !shouldCallPull(rc) && defaultDesiredSize(rc) <= 0;
        if (backpressure !== ts._backpressure) setBackpressure(ts, true);
    }
    error(reason) { transformError(this._stream, reason); }
    terminate() {
        const ts = this._stream;
        const rc = ts._readable._controller;
        if (canCloseOrEnqueue(rc)) rc.close();
        transformError(ts, makeTypeError('The stream was terminated'));
    }
    get [Symbol.toStringTag]() { return 'TransformStreamDefaultController'; }
}

// ---- text streams ----
class TextEncoderStream extends TransformStream {
    constructor() {
        const encoder = new TextEncoder();
        let pending = '';
        super({
            transform(chunk, controller) {
                let s = pending + String(chunk);
                pending = '';
                const last = s.charCodeAt(s.length - 1);
                if (last >= 0xd800 && last < 0xdc00) { pending = s[s.length - 1]; s = s.slice(0, -1); }
                if (s) controller.enqueue(encoder.encode(s));
            },
            flush(controller) { if (pending) controller.enqueue(encoder.encode('�')); },
        });
    }
    get encoding() { return 'utf-8'; }
}
class TextDecoderStream extends TransformStream {
    constructor(label = 'utf-8', options = {}) {
        const decoder = new TextDecoder(label, options);
        super({
            transform(chunk, controller) {
                const s = decoder.decode(chunk, { stream: true });
                if (s) controller.enqueue(s);
            },
            flush(controller) {
                const s = decoder.decode();
                if (s) controller.enqueue(s);
            },
        });
        this._decoder = decoder;
    }
    get encoding() { return this._decoder.encoding; }
    get fatal() { return this._decoder.fatal; }
    get ignoreBOM() { return this._decoder.ignoreBOM; }
}

// The byte controller's own pull test.
const origCallPull = callPullIfNeeded;
module.exports = {
    ReadableStream, ReadableStreamDefaultReader, ReadableStreamBYOBReader, ReadableStreamDefaultController,
    ReadableByteStreamController, ReadableStreamBYOBRequest, WritableStream, WritableStreamDefaultWriter,
    WritableStreamDefaultController, TransformStream, TransformStreamDefaultController, CountQueuingStrategy,
    ByteLengthQueuingStrategy, TextEncoderStream, TextDecoderStream, readAll, isDisturbed: (s) => s._disturbed,
};
void origCallPull; void byteShouldCallPull;
