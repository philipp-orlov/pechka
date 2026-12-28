// The WHATWG Streams standard: ReadableStream (default and byte), its readers, WritableStream, TransformStream, the
// queuing strategies, pipeTo, pipeThrough, tee, async iteration, ReadableStream.from, TextEncoderStream and
// TextDecoderStream. The algorithms follow the standard's; names in comments are its abstract operations.
'use strict';

const kState = Symbol('state');

function codeError(message, code) { const e = new TypeError(message); e.code = code; return e; }
function stateError(message) { return codeError('Invalid state: ' + message, 'ERR_INVALID_STATE'); }
function rejected(e) { return Promise.reject(e); }
function ignore() {}
function markHandled(p) { p.then(undefined, ignore); return p; }
const isObject = (v) => (typeof v === 'object' && v !== null) || typeof v === 'function';

/// Runs `done(value)` once `result`, which a function of the program gave, has settled, or `failed(error)`.
function after(result, done, failed) {
    if (isObject(result)) Promise.resolve(result).then(done, failed);
    else queueMicrotask(done);
}

/// A promise that a program sees only by asking for it (`closed`, `ready`): made then. A failure of it needs no handler.
class Later {
    constructor() {
        this.settled = 0;  // 1 resolved, 2 rejected
        this._reason = undefined;
        this._r = null;    // Promise.withResolvers, once asked for
    }
    get promise() {
        if (this._r === null) {
            const r = this._r = Promise.withResolvers();
            if (this.settled === 1) r.resolve(undefined);
            else if (this.settled === 2) { r.reject(this._reason); markHandled(r.promise); }
        }
        return this._r.promise;
    }
    resolve() {
        if (this.settled !== 0) return;
        this.settled = 1;
        if (this._r !== null) this._r.resolve(undefined);
    }
    reject(e) {
        if (this.settled !== 0) return;
        this.settled = 2;
        this._reason = e;
        if (this._r !== null) { this._r.reject(e); markHandled(this._r.promise); }
    }
}
function failedLater(e) { const l = new Later(); l.reject(e); return l; }

/// Bun's text for a value of these classes: `Name { key: value, ... }`.
function shown(C, view) {
    Object.defineProperty(C.prototype, Symbol.for('nodejs.util.inspect.custom'), {
        value(depth, options, inspect) { return `${C.name} ${inspect(view(this), options)}`; }, writable: true, configurable: true,
    });
}
function enumerable(C, ...names) { for (const name of names) Object.defineProperty(C.prototype, name, { enumerable: true }); }

// ---- queuing strategies ----
const one = Object.defineProperty(() => 1, 'name', { value: 'size' });
const byteLengthOf = Object.defineProperty((chunk) => chunk.byteLength, 'name', { value: 'size' });
function strategyInit(init) {
    if (!isObject(init)) throw new TypeError(init === undefined ? 'Not enough arguments' : 'Type error');
    if (init.highWaterMark === undefined) throw new TypeError("QueuingStrategyInit requires a 'highWaterMark' member");
    return Number(init.highWaterMark);
}
class CountQueuingStrategy {
    constructor(init) { this._hwm = strategyInit(init); }
    get highWaterMark() { return this._hwm; }
    get size() { return one; }
    get [Symbol.toStringTag]() { return 'CountQueuingStrategy'; }
}
class ByteLengthQueuingStrategy {
    constructor(init) { this._hwm = strategyInit(init); }
    get highWaterMark() { return this._hwm; }
    get size() { return byteLengthOf; }
    get [Symbol.toStringTag]() { return 'ByteLengthQueuingStrategy'; }
}
for (const C of [CountQueuingStrategy, ByteLengthQueuingStrategy]) {
    enumerable(C, 'highWaterMark', 'size');
    shown(C, (s) => ({ highWaterMark: s._hwm }));
}
/// An argument of a constructor, which may be left out.
function dictionary(v, name, which) {
    if (v === undefined || (v === null && which !== 'first argument')) return kNothing;
    if (!isObject(v)) throw new TypeError(`${name} constructor takes an object as ${which}`);
    return v;
}
const kNothing = Object.freeze({ __proto__: null });
function highWaterMarkOf(strategy, fallback) {
    const value = strategy.highWaterMark;
    if (value === undefined) return fallback;
    const h = Number(value);
    if (Number.isNaN(h) || h < 0) throw new RangeError("The queuing strategy's highWaterMark must be a non-negative, non-NaN number");
    return h;
}
/// The program's function for the size of a chunk; null when each counts as one.
function sizeOf(strategy) {
    const size = strategy.size;
    if (size === undefined || size === one) return null;
    if (typeof size !== 'function') throw new TypeError("The queuing strategy's 'size' property must be a function");
    return size;
}
/// The size of one chunk by that function.
function chunkSize(size, chunk) {
    const n = Number(size(chunk));
    if (!(n >= 0) || n === Infinity) throw new RangeError("The queuing strategy's chunk size must be a non-negative, finite number");
    return n;
}
function member(from, name, what) {
    const f = from[name];
    if (f !== undefined && typeof f !== 'function') throw new TypeError(`The ${what} '${name}' property must be a function`);
    return f;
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
        const source = dictionary(underlyingSource, 'ReadableStream', 'first argument');
        const queuing = dictionary(strategy, 'ReadableStream', 'second argument, if any');
        initReadable(this);
        // (The order of the reads is that of the standard's dictionaries.)
        const mark = highWaterMarkOf(queuing, undefined), size = sizeOf(queuing);
        const chunk = source.autoAllocateChunkSize, what = "underlying source's";
        const cancel = member(source, 'cancel', what), pull = member(source, 'pull', what), start = member(source, 'start', what), type = source.type;
        if (type === undefined) {
            setUpDefaultController(this, source, start, pull, cancel, mark === undefined ? 1 : mark, size);
        } else if (String(type) === 'bytes') {
            if (queuing.size !== undefined) throw new RangeError('The queuing strategy of a readable byte stream cannot have a size function');
            if (chunk !== undefined && !(Number(chunk) >= 1)) throw new TypeError('autoAllocateChunkSize must be greater than 0');
            setUpByteController(this, source, start, pull, cancel, mark === undefined ? 0 : mark, chunk);
        } else if (type === 'direct') {
            const d = directSource(source);
            setUpDefaultController(this, d, undefined, d.pull, d.cancel, 0, null);
        } else {
            throw new TypeError(`'${String(type)}' is not a valid underlying source 'type'; expected "bytes", "direct", or undefined`);
        }
    }
    get locked() { return this._reader !== undefined; }
    cancel(reason) {
        if (this._reader !== undefined) return rejected(stateError('ReadableStream is locked'));
        return readableStreamCancel(this, reason);
    }
    getReader(options) {
        if (options === undefined || options === null) return new ReadableStreamDefaultReader(this);
        if (!isObject(options)) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
        const mode = options.mode;
        if (mode === undefined) return new ReadableStreamDefaultReader(this);
        if (String(mode) === 'byob') return new ReadableStreamBYOBReader(this);
        throw codeError(`The property 'options.mode' is invalid. Received ${require('internal/inspect').inspect(mode)}`, 'ERR_INVALID_ARG_VALUE');
    }
    pipeThrough(transform, options = undefined) {
        if (!isObject(transform) || !(transform.readable instanceof ReadableStream)) throw new TypeError("The transform's 'readable' property must be a ReadableStream");
        const { readable, writable } = transform;
        if (!(writable instanceof WritableStream)) throw new TypeError("The transform's 'writable' property must be a WritableStream");
        const o = pipeOptions(options);
        if (this._reader !== undefined) throw stateError('The ReadableStream is locked');
        if (writable._writer !== undefined) throw stateError('The WritableStream is locked');
        markHandled(pipeTo(this, writable, o));
        return readable;
    }
    pipeTo(destination, options = undefined) {
        if (!(destination instanceof WritableStream)) return rejected(new TypeError('ReadableStream.prototype.pipeTo requires a WritableStream destination'));
        let o;
        try { o = pipeOptions(options); } catch (e) { return rejected(e); }
        if (this._reader !== undefined) return rejected(stateError('The ReadableStream is locked'));
        if (destination._writer !== undefined) return rejected(stateError('The WritableStream is locked'));
        return pipeTo(this, destination, o);
    }
    tee() { return readableStreamTee(this); }
    values(options = undefined) {
        const preventCancel = options !== undefined && options !== null && !!options.preventCancel;
        return new ReadableStreamAsyncIterator(this.getReader(), preventCancel);
    }
    static from(asyncIterable) {
        if (asyncIterable instanceof ReadableStream) return asyncIterable;
        const method = asyncIterable[Symbol.asyncIterator] || asyncIterable[Symbol.iterator];
        if (typeof method !== 'function') throw codeError(`${require('internal/inspect').inspect(asyncIterable)} must be iterable`, 'ERR_ARG_NOT_ITERABLE');
        const iterator = method.call(asyncIterable);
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
function initReadable(stream) {
    stream[kState] = 'readable';
    stream._reader = undefined;
    stream._storedError = undefined;
    stream._disturbed = false;
    stream._controller = undefined;
}
enumerable(ReadableStream, 'locked', 'cancel', 'getReader', 'pipeThrough', 'pipeTo', 'tee', 'values');
Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, { value: ReadableStream.prototype.values, writable: true, configurable: true });
shown(ReadableStream, (s) => ({ locked: s.locked, state: s[kState], supportsBYOB: s._controller instanceof ReadableByteStreamController }));
function pipeOptions(options) {
    if (options === undefined || options === null) return kNothing;
    const { preventAbort, preventCancel, preventClose, signal } = options;
    if (signal !== undefined && !(signal instanceof require('web/events').AbortSignal)) throw new TypeError("The pipe options' 'signal' property must be an AbortSignal");
    return { preventAbort: !!preventAbort, preventCancel: !!preventCancel, preventClose: !!preventClose, signal };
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

/// The chunks of a whole stream, taken with no promise between them.
class WholeRead {
    constructor(reader) {
        const r = Promise.withResolvers();
        this.promise = r.promise;
        this._resolve = r.resolve;
        this._reject = r.reject;
        this._reader = reader;
        this._chunks = [];
        this._run = () => this.run();
    }
    /// Takes the chunks that wait, then asks for one more.
    run() {
        const { _controller: c } = this._reader._stream, stream = this._reader._stream;
        while (stream[kState] === 'readable' && c._queue.length !== 0) this._chunks.push(c._take());
        readerRead(this._reader, this);
    }
    chunk(value) {
        this._chunks.push(value);
        queueMicrotask(this._run);  // (as a loop with `await reader.read()`: the source's `pull` never runs within its `enqueue`)
    }
    close() { this._resolve(this._chunks); }
    error(e) { this._reject(e); }
}
function chunksOf(stream) {
    const whole = new WholeRead(stream.getReader());
    whole.run();
    return whole.promise;
}

// What Response and the runtime use to read a stream whole.
async function readAll(stream) {
    const chunks = await chunksOf(stream);
    let total = 0;
    for (let i = 0; i < chunks.length; i++) {
        const value = chunks[i];
        const bytes = value instanceof Uint8Array ? value : typeof value === 'string' ? native.text.encodeUtf8(value) :
            ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) :
            value instanceof ArrayBuffer ? new Uint8Array(value) : null;
        if (bytes === null) throw new TypeError('The stream gave a chunk that is not bytes');
        chunks[i] = bytes;
        total += bytes.length;
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
}
/// Ends a stream that nothing was read from: what it would give was taken from where it is.
function finish(stream) {
    stream._disturbed = true;
    readableStreamClose(stream);
}

function readableStreamCancel(stream, reason) {
    stream._disturbed = true;
    if (stream[kState] === 'closed') return Promise.resolve(undefined);
    if (stream[kState] === 'errored') return rejected(stream._storedError);
    readableStreamClose(stream);
    const reader = stream._reader;
    if (reader instanceof ReadableStreamBYOBReader) {
        for (const r of reader._readIntoRequests.splice(0)) r.close(undefined);
    }
    return stream._controller._cancel(reason);
}
function readableStreamClose(stream) {
    stream[kState] = 'closed';
    const reader = stream._reader;
    if (reader === undefined) return;
    reader._closed.resolve();
    if (reader._readRequests !== undefined && reader._readRequests.length !== 0) for (const r of reader._readRequests.splice(0)) r.close();
}
function readableStreamError(stream, e) {
    stream[kState] = 'errored';
    stream._storedError = e;
    const reader = stream._reader;
    if (reader === undefined) return;
    reader._closed.reject(e);
    for (const r of (reader._readRequests !== undefined ? reader._readRequests : reader._readIntoRequests).splice(0)) r.error(e);
}
/// The requests of a default reader that wait for a chunk: 0 without one.
function waitingReads(stream) {
    const reader = stream._reader;
    return reader !== undefined && reader._readRequests !== undefined ? reader._readRequests.length : 0;
}

// ---- readers ----
class ReaderBase {
    _init(stream) {
        this._stream = stream;
        stream._reader = this;
        this._closed = new Later();
        if (stream[kState] === 'closed') this._closed.resolve();
        else if (stream[kState] === 'errored') this._closed.reject(stream._storedError);
    }
    _release() {
        const stream = this._stream, e = stateError('Reader released');
        if (this._closed.settled !== 0) this._closed = new Later();
        this._closed.reject(e);
        stream._controller._release();
        stream._reader = undefined;
        this._stream = undefined;
    }
}
function takeStream(stream, name) {
    if (!(stream instanceof ReadableStream)) throw new TypeError(`${name} constructor requires a ReadableStream as its first argument`);
    if (stream._reader !== undefined) throw stateError('ReadableStream is locked');
}
const detached = () => stateError('The reader is not attached to a stream');

/// A `read` that waits for its chunk. (A read request has the functions chunk, close and error.)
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
        takeStream(stream, 'ReadableStreamDefaultReader');
        super();
        this._readRequests = [];
        this._init(stream);
    }
    get closed() { return this._closed.promise; }
    cancel(reason) {
        if (this._stream === undefined) return rejected(detached());
        return readableStreamCancel(this._stream, reason);
    }
    read() {
        const stream = this._stream;
        if (stream === undefined) return rejected(detached());
        stream._disturbed = true;
        const state = stream[kState];
        if (state === 'readable') {
            const c = stream._controller;
            if (c._queue.length !== 0) return Promise.resolve({ value: c._take(), done: false });
            const request = new ReadRequest();
            c._wait(request);
            return request.promise;
        }
        return state === 'closed' ? Promise.resolve({ value: undefined, done: true }) : rejected(stream._storedError);
    }
    releaseLock() {
        if (this._stream === undefined) return;
        this._release();
        if (this._readRequests.length !== 0) {
            const e = stateError('Releasing reader');
            for (const r of this._readRequests.splice(0)) r.error(e);
        }
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamDefaultReader'; }
}
enumerable(ReadableStreamDefaultReader, 'closed', 'cancel', 'read', 'releaseLock');
shown(ReadableStreamDefaultReader, (r) => ({ stream: r._stream, readRequests: r._readRequests.length, close: r.closed }));
/// `read` for a request of this module, which gets its chunk with no promise between.
function readerRead(reader, request) {
    const stream = reader._stream, state = stream[kState];
    stream._disturbed = true;
    if (state === 'closed') request.close();
    else if (state === 'errored') request.error(stream._storedError);
    else if (stream._controller._queue.length !== 0) request.chunk(stream._controller._take());
    else stream._controller._wait(request);
}

class ReadableStreamBYOBReader extends ReaderBase {
    constructor(stream) {
        takeStream(stream, 'ReadableStreamBYOBReader');
        if (!(stream._controller instanceof ReadableByteStreamController)) throw new TypeError('A BYOB reader requires a ReadableStream with an underlying byte source');
        super();
        this._readRequests = undefined;
        this._readIntoRequests = [];
        this._init(stream);
    }
    get closed() { return this._closed.promise; }
    cancel(reason) {
        if (this._stream === undefined) return rejected(detached());
        return readableStreamCancel(this._stream, reason);
    }
    read(view, options = undefined) {
        if (!ArrayBuffer.isView(view)) return rejected(new TypeError('ReadableStreamBYOBReader.prototype.read requires an ArrayBufferView'));
        if (view.byteLength === 0) return rejected(stateError('The view passed to read() must have a non-zero byteLength'));
        if (view.buffer.byteLength === 0) return rejected(stateError("The view's buffer must have a non-zero byteLength"));
        const min = options !== undefined && options !== null && options.min !== undefined ? Number(options.min) : 1;
        if (!(min >= 1)) return rejected(new TypeError('The min option must be greater than 0'));
        if (min > (view.length === undefined ? view.byteLength : view.length)) return rejected(new RangeError('The min option is larger than the view'));
        const stream = this._stream;
        if (stream === undefined) return rejected(detached());
        const r = Promise.withResolvers();
        stream._disturbed = true;
        const request = {
            chunk: (value) => r.resolve({ value, done: false }),
            close: (value) => r.resolve({ value, done: true }),
            error: r.reject,
        };
        if (stream[kState] === 'errored') request.error(stream._storedError);
        else stream._controller._pullInto(view, min, request);
        return r.promise;
    }
    releaseLock() {
        if (this._stream === undefined) return;
        this._release();
        const e = stateError('Releasing reader');
        for (const r of this._readIntoRequests.splice(0)) r.error(e);
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamBYOBReader'; }
}
enumerable(ReadableStreamBYOBReader, 'closed', 'cancel', 'read', 'releaseLock');
shown(ReadableStreamBYOBReader, (r) => ({ stream: r._stream, readIntoRequests: r._readIntoRequests.length, close: r.closed }));

// ---- the default controller ----
class ReadableStreamDefaultController {
    constructor(key) {
        if (key !== kCreate) throw illegal();
        this._stream = undefined;
        this._queue = [];
        this._sizes = null;     // of the chunks in the queue, when the program counts them; else each is one
        this._queueTotal = 0;
        this._strategyHWM = 0;
        this._size = null;
        this._source = undefined;
        this._pullOf = undefined;
        this._cancelOf = undefined;
        this._started = this._closeRequested = this._pullAgain = this._pulling = false;
        this._pulled = this._pullFailed = null;  // what follows a pull, made at the first
    }
    get desiredSize() { return desiredSizeOf(this); }
    close() {
        if (!canCloseOrEnqueue(this)) throw stateError('Controller is already closed');
        closeController(this);
    }
    enqueue(chunk = undefined) {
        if (!canCloseOrEnqueue(this)) throw stateError('Controller is already closed');
        enqueueChunk(this, chunk);
    }
    error(e = undefined) { controllerError(this, e); }
    _cancel(reason) {
        this._queue = [];
        this._queueTotal = 0;
        return cancelSource(this, reason);
    }
    /// The first chunk of the queue, which has one.
    _take() {
        const chunk = this._queue.shift();
        if (this._sizes === null) this._queueTotal--;
        else this._queueTotal = Math.max(0, this._queueTotal - this._sizes.shift());
        if (this._closeRequested && this._queue.length === 0) {
            clearAlgorithms(this);
            readableStreamClose(this._stream);
        } else {
            callPullIfNeeded(this);
        }
        return chunk;
    }
    _wait(request) {
        this._stream._reader._readRequests.push(request);
        callPullIfNeeded(this);
    }
    _release() {}
    get [Symbol.toStringTag]() { return 'ReadableStreamDefaultController'; }
}
enumerable(ReadableStreamDefaultController, 'desiredSize', 'close', 'enqueue', 'error');
shown(ReadableStreamDefaultController, () => ({}));
const kCreate = Symbol('create');
const illegal = () => codeError('Illegal constructor', 'ERR_ILLEGAL_CONSTRUCTOR');

function desiredSizeOf(c) {
    const state = c._stream[kState];
    if (state === 'readable') return c._strategyHWM - c._queueTotal;
    return state === 'errored' ? null : 0;
}
function canCloseOrEnqueue(c) { return !c._closeRequested && c._stream[kState] === 'readable'; }
function closeController(c) {
    c._closeRequested = true;
    if (c._queue.length === 0) {
        clearAlgorithms(c);
        readableStreamClose(c._stream);
    }
}
function enqueueChunk(c, chunk) {
    const stream = c._stream;
    if (waitingReads(stream) !== 0) {
        stream._reader._readRequests.shift().chunk(chunk);
    } else if (c._size === null) {
        c._queue.push(chunk);
        c._queueTotal++;
    } else {
        let size;
        try { size = chunkSize(c._size, chunk); } catch (e) { controllerError(c, e); throw e; }
        // (The program's function may have closed or failed the stream.)
        if (c._sizes === null) c._sizes = [];
        c._queue.push(chunk);
        c._sizes.push(size);
        c._queueTotal += size;
    }
    callPullIfNeeded(c);
}
function shouldCallPull(c) {
    if (!c._started || !canCloseOrEnqueue(c)) return false;
    return waitingReads(c._stream) !== 0 || c._strategyHWM - c._queueTotal > 0;
}
function callPullIfNeeded(c) {
    if (c._pullOf === undefined && !c._bytes) return;  // (nothing would come of it)
    if (!(c._bytes ? byteShouldCallPull(c) : shouldCallPull(c))) return;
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
    let result;
    try { if (c._pullOf !== undefined) result = c._pullOf.call(c._source, c); } catch (e) { result = rejected(e); }
    after(result, c._pulled, c._pullFailed);
}
/// The program's `cancel`, as a promise of nothing.
function cancelSource(c, reason) {
    const source = c._source, cancel = c._cancelOf;
    clearAlgorithms(c);
    let result;
    try { if (cancel !== undefined) result = cancel.call(source, reason); } catch (e) { result = rejected(e); }
    return Promise.resolve(result).then(ignore);
}
function clearAlgorithms(c) {
    c._source = c._pullOf = c._cancelOf = undefined;
    c._size = null;
}
function controllerError(c, e) {
    if (c._stream[kState] !== 'readable') return;
    c._queue = [];
    c._queueTotal = 0;
    if (c._bytes) c._pendingPullIntos = [];
    clearAlgorithms(c);
    readableStreamError(c._stream, e);
}
ReadableStreamDefaultController.prototype._bytes = false;
Object.defineProperty(ReadableStreamDefaultController.prototype, '_bytes', { enumerable: false });
function setUpDefaultController(stream, source, start, pull, cancel, hwm, size) {
    const c = new ReadableStreamDefaultController(kCreate);
    c._stream = stream;
    c._strategyHWM = hwm;
    c._size = size;
    c._source = source;
    c._pullOf = pull;
    c._cancelOf = cancel;
    stream._controller = c;
    startController(c, start === undefined ? undefined : start.call(source, c));
}
function startController(c, result) {
    after(result, () => {
        c._started = true;
        callPullIfNeeded(c);
    }, (e) => controllerError(c, e));
}

// ---- the byte controller (pull-into requests filled from the queue; no zero-copy across views) ----
class ReadableByteStreamController {
    constructor(key) {
        if (key !== kCreate) throw illegal();
        this._stream = undefined;
        this._queue = [];
        this._queueTotal = 0;
        this._strategyHWM = 0;
        this._size = null;
        this._source = undefined;
        this._pullOf = undefined;
        this._cancelOf = undefined;
        this._started = this._closeRequested = this._pullAgain = this._pulling = false;
        this._pulled = this._pullFailed = null;
        this._pendingPullIntos = [];
        this._byobRequest = null;
        this._autoAllocateChunkSize = undefined;
    }
    get byobRequest() {
        if (this._byobRequest === null && this._pendingPullIntos.length > 0) {
            const p = this._pendingPullIntos[0];
            const r = this._byobRequest = new ReadableStreamBYOBRequest(kCreate);
            r._controller = this;
            r._view = new Uint8Array(p.buffer, p.byteOffset + p.bytesFilled, p.byteLength - p.bytesFilled);
        }
        return this._byobRequest;
    }
    get desiredSize() { return desiredSizeOf(this); }
    close() {
        if (!canCloseOrEnqueue(this)) throw stateError('ReadableStream is already closed');
        if (this._queueTotal > 0) { this._closeRequested = true; return; }
        if (this._pendingPullIntos.length > 0 && this._pendingPullIntos[0].bytesFilled % this._pendingPullIntos[0].elementSize !== 0) {
            const e = new TypeError('A partial element is left');
            controllerError(this, e);
            throw e;
        }
        clearAlgorithms(this);
        readableStreamClose(this._stream);
        for (const p of this._pendingPullIntos.splice(0)) p.request.close(filledView(p));
    }
    enqueue(chunk) {
        if (!ArrayBuffer.isView(chunk)) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('buffer', ['Buffer', 'TypedArray', 'DataView'], chunk);
        const { buffer, byteOffset, byteLength } = chunk;
        if (byteLength === 0) throw stateError('chunk ArrayBuffer is zero-length or detached');
        if (!canCloseOrEnqueue(this)) throw stateError('ReadableStream is already closed');
        this._enqueue(new Uint8Array(transferred(buffer), byteOffset, byteLength));
    }
    /// `enqueue` of bytes that nothing else uses: they go to the reader as they are.
    _enqueue(bytes) {
        this._byobRequest = null;
        const stream = this._stream;
        if (this._queue.length === 0 && waitingReads(stream) !== 0) {
            // (With `autoAllocateChunkSize` the request had room of its own, which goes away unused.)
            if (this._pendingPullIntos.length !== 0) this._pendingPullIntos.shift();
            stream._reader._readRequests.shift().chunk(bytes);
        } else {
            this._queue.push(bytes);
            this._queueTotal += bytes.byteLength;
            if (this._pendingPullIntos.length !== 0) fillPullIntos(this);
        }
        callPullIfNeeded(this);
    }
    error(e = undefined) { controllerError(this, e); }
    _cancel(reason) {
        this._queue = [];
        this._queueTotal = 0;
        this._pendingPullIntos = [];
        return cancelSource(this, reason);
    }
    _take() {
        const chunk = this._queue.shift();
        this._queueTotal -= chunk.byteLength;
        if (this._queueTotal === 0 && this._closeRequested) {
            clearAlgorithms(this);
            readableStreamClose(this._stream);
        } else callPullIfNeeded(this);
        return chunk;
    }
    _wait(request) {
        const size = this._autoAllocateChunkSize;
        if (size !== undefined)
            this._pendingPullIntos.push({ buffer: new ArrayBuffer(size), byteOffset: 0, byteLength: size, bytesFilled: 0, minimumFill: 1, elementSize: 1, ctor: Uint8Array, byob: false, request });
        this._stream._reader._readRequests.push(request);
        callPullIfNeeded(this);
    }
    _pullInto(view, min, request) {
        const elementSize = view.BYTES_PER_ELEMENT || 1;
        const { byteOffset, byteLength, constructor } = view;
        const p = {
            buffer: transferred(view.buffer), byteOffset, byteLength, bytesFilled: 0,
            minimumFill: min * elementSize, elementSize, ctor: constructor, byob: true, request,
        };
        const stream = this._stream;
        if (stream[kState] === 'closed') {
            request.close(new p.ctor(p.buffer, p.byteOffset, 0));
            return;
        }
        stream._reader._readIntoRequests.push(request);
        this._pendingPullIntos.push(p);
        fillPullIntos(this);
        callPullIfNeeded(this);
    }
    _release() {
        // (What a source may still write to the room of the first goes to the queue: nobody waits for it.)
        if (this._pendingPullIntos.length > 0) {
            this._pendingPullIntos = [this._pendingPullIntos[0]];
            this._pendingPullIntos[0].request = null;
        }
    }
    get [Symbol.toStringTag]() { return 'ReadableByteStreamController'; }
}
enumerable(ReadableByteStreamController, 'byobRequest', 'desiredSize', 'close', 'enqueue', 'error');
shown(ReadableByteStreamController, () => ({}));
Object.defineProperty(ReadableByteStreamController.prototype, '_bytes', { value: true });

/// The bytes of a buffer in one of our own: the program's is detached, as in the standard. (Shared memory is copied.)
const transferred = (buffer) => typeof buffer.transfer === 'function' && buffer.maxByteLength === buffer.byteLength ? buffer.transfer() : buffer.slice(0);
const filledView = (p) => new p.ctor(p.buffer, p.byteOffset, Math.floor(p.bytesFilled / p.elementSize));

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
        // Part of an element stays in the queue.
        const over = p.bytesFilled % p.elementSize;
        if (over !== 0) {
            const end = p.byteOffset + p.bytesFilled;
            c._queue.unshift(new Uint8Array(p.buffer.slice(end - over, end)));
            c._queueTotal += over;
        }
        answerPullInto(c, p);
        if (over !== 0) break;
    }
    if (c._queueTotal === 0 && c._closeRequested && stream[kState] === 'readable') {
        clearAlgorithms(c);
        readableStreamClose(stream);
        for (const p of c._pendingPullIntos.splice(0)) if (p.request !== null) p.request.close(filledView(p));
    }
}
/// Gives the first pull-into request what is in its room.
function answerPullInto(c, p) {
    c._pendingPullIntos.shift();
    c._byobRequest = null;
    const view = filledView(p), request = p.request;
    if (request === null) {
        // Its reader has gone: the bytes are for the next.
        c._queue.push(new Uint8Array(p.buffer, p.byteOffset, p.bytesFilled));
        c._queueTotal += p.bytesFilled;
        return;
    }
    const waiting = p.byob ? c._stream._reader._readIntoRequests : c._stream._reader._readRequests;
    const i = waiting.indexOf(request);
    if (i >= 0) waiting.splice(i, 1);
    request.chunk(view);
}

class ReadableStreamBYOBRequest {
    constructor(key) {
        if (key !== kCreate) throw illegal();
        this._controller = undefined;
        this._view = null;
    }
    get view() { return this._view; }
    respond(bytesWritten) {
        const c = this._controller;
        if (c === undefined) throw stateError('This BYOB request has been invalidated');
        bytesWritten = Number(bytesWritten);
        if (!(bytesWritten >= 0)) throw new TypeError('bytesWritten must be a non-negative number');
        respondInto(c, this, bytesWritten, transferred(c._pendingPullIntos[0].buffer));
    }
    respondWithNewView(view) {
        const c = this._controller;
        if (!ArrayBuffer.isView(view)) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('view', ['Buffer', 'TypedArray', 'DataView'], view);
        if (c === undefined) throw stateError('This BYOB request has been invalidated');
        const p = c._pendingPullIntos[0];
        if (view.byteOffset !== p.byteOffset + p.bytesFilled) throw new RangeError('The view starts at another place than the one of the request');
        if (view.buffer.byteLength !== p.buffer.byteLength || view.byteLength > p.byteLength - p.bytesFilled) throw new RangeError('The view has another size than the one of the request');
        const n = view.byteLength;
        respondInto(c, this, n, transferred(view.buffer));
    }
    get [Symbol.toStringTag]() { return 'ReadableStreamBYOBRequest'; }
}
enumerable(ReadableStreamBYOBRequest, 'view', 'respond', 'respondWithNewView');
shown(ReadableStreamBYOBRequest, (r) => ({ view: r._view, controller: r._controller }));
/// The source has written `n` more bytes to the room of the first pull-into request, which is in `buffer` now.
function respondInto(c, request, n, buffer) {
    const p = c._pendingPullIntos[0], closed = c._stream[kState] === 'closed';
    p.buffer = buffer;
    if (closed ? n !== 0 : n === 0) throw new TypeError(closed ? 'bytesWritten must be 0 on a closed stream' : 'bytesWritten must be greater than 0');
    if (p.bytesFilled + n > p.byteLength) throw new RangeError('bytesWritten is larger than the view');
    p.bytesFilled += n;
    request._controller = undefined;
    request._view = null;
    c._byobRequest = null;
    if (closed) {
        for (const q of c._pendingPullIntos.splice(0)) if (q.request !== null) q.request.close(filledView(q));
        return;
    }
    if (p.request === null || p.bytesFilled >= p.minimumFill) {
        const over = p.request === null ? 0 : p.bytesFilled % p.elementSize;
        if (over !== 0) {
            const end = p.byteOffset + p.bytesFilled;
            c._queue.unshift(new Uint8Array(p.buffer.slice(end - over, end)));
            c._queueTotal += over;
        }
        answerPullInto(c, p);
        if (c._pendingPullIntos.length !== 0) fillPullIntos(c);
    }
    callPullIfNeeded(c);
}

function setUpByteController(stream, source, start, pull, cancel, hwm, autoAllocateChunkSize) {
    const c = new ReadableByteStreamController(kCreate);
    c._stream = stream;
    c._strategyHWM = hwm;
    if (autoAllocateChunkSize !== undefined) c._autoAllocateChunkSize = Math.floor(autoAllocateChunkSize);
    c._source = source;
    c._pullOf = pull;
    c._cancelOf = cancel;
    stream._controller = c;
    startController(c, start === undefined ? undefined : start.call(source, c));
}
// shouldCallPull for the byte controller looks at pending pull-intos too.
function byteShouldCallPull(c) {
    if (!c._started || !canCloseOrEnqueue(c)) return false;
    return waitingReads(c._stream) !== 0 || c._pendingPullIntos.length > 0 || c._strategyHWM - c._queueTotal > 0;
}

// ---- tee and iteration ----
/// Two streams of what one gives: also the source of both and the request that reads for them.
class Tee {
    constructor(stream) {
        this._reader = stream.getReader();
        this._stream = stream;
        this._reading = this._readAgain = false;
        this._canceled = [false, false];
        this._reasons = [undefined, undefined];
        this._cancel = Promise.withResolvers();
        this._value = undefined;
        this._give = () => this._put();
        const bytes = stream._controller._bytes;
        this.branches = [0, 1].map((i) => new ReadableStream({
            type: bytes ? 'bytes' : undefined,
            pull: () => { this._pull(); },
            cancel: (reason) => {
                this._canceled[i] = true;
                this._reasons[i] = reason;
                if (this._canceled[1 - i]) this._cancel.resolve(readableStreamCancel(stream, this._reasons));
                return this._cancel.promise;
            },
        }));
        this._reader.closed.then(undefined, (e) => {
            for (const b of this.branches) controllerError(b._controller, e);
            if (!this._canceled[0] || !this._canceled[1]) this._cancel.resolve(undefined);
        });
    }
    _pull() {
        if (this._reading) { this._readAgain = true; return; }
        this._reading = true;
        readerRead(this._reader, this);
    }
    chunk(value) {
        this._value = value;
        queueMicrotask(this._give);
    }
    _put() {
        const value = this._value;
        this._value = undefined;
        this._readAgain = false;
        for (let i = 0; i < 2; i++) {
            const c = this.branches[i]._controller;
            if (this._canceled[i] || !canCloseOrEnqueue(c)) continue;
            if (c._bytes) c._enqueue(i === 1 && !this._canceled[0] ? value.slice() : value);
            else { try { enqueueChunk(c, value); } catch {} }
        }
        this._reading = false;
        if (this._readAgain) this._pull();
    }
    close() {
        this._reading = false;
        for (let i = 0; i < 2; i++) {
            const c = this.branches[i]._controller;
            if (!this._canceled[i] && canCloseOrEnqueue(c)) c.close();
        }
        if (!this._canceled[0] || !this._canceled[1]) this._cancel.resolve(undefined);
    }
    error() { this._reading = false; }
}
function readableStreamTee(stream) { return new Tee(stream).branches; }

const asyncIteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf(async function* () {}).prototype);
/// The request of one `next()`.
class IteratorRead {
    constructor(iterator) {
        const r = Promise.withResolvers();
        this.promise = r.promise;
        this._resolve = r.resolve;
        this._reject = r.reject;
        this._iterator = iterator;
    }
    chunk(value) { this._iterator._ongoing = null; this._resolve({ value, done: false }); }
    close() { iteratorEnd(this._iterator); this._resolve({ value: undefined, done: true }); }
    error(e) { iteratorEnd(this._iterator); this._reject(e); }
}
class ReadableStreamAsyncIterator {
    constructor(reader, preventCancel) {
        hide(this, '_reader', reader);
        hide(this, '_preventCancel', preventCancel);
        hide(this, '_finished', false);
        hide(this, '_ongoing', null);  // the promise of a `next` or `return` that has not settled
    }
    next() {
        if (this._ongoing === null) return iteratorNext(this);
        const again = () => { this._ongoing = null; return iteratorNext(this); };
        return this._ongoing = this._ongoing.then(again, again);
    }
    return(value) {
        const steps = () => {
            this._ongoing = null;
            if (this._finished) return Promise.resolve({ value, done: true });
            this._finished = true;
            const canceled = this._preventCancel ? undefined : this._reader.cancel(value);
            this._reader.releaseLock();
            return canceled === undefined ? Promise.resolve({ value, done: true }) : canceled.then(() => ({ value, done: true }));
        };
        return this._ongoing !== null ? this._ongoing = this._ongoing.then(steps, steps) : steps();
    }
}
function iteratorNext(it) {
    if (it._finished) return Promise.resolve({ value: undefined, done: true });
    const stream = it._reader._stream, c = stream._controller;
    if (stream[kState] === 'readable' && c._queue.length !== 0) {
        stream._disturbed = true;
        return Promise.resolve({ value: c._take(), done: false });
    }
    const request = new IteratorRead(it);
    it._ongoing = request.promise;
    readerRead(it._reader, request);
    return request.promise;
}
function iteratorEnd(it) {
    it._ongoing = null;
    it._finished = true;
    it._reader.releaseLock();
}
function hide(o, name, value) { Object.defineProperty(o, name, { value, writable: true }); }
Object.setPrototypeOf(ReadableStreamAsyncIterator.prototype, asyncIteratorPrototype);
enumerable(ReadableStreamAsyncIterator, 'next', 'return');
delete ReadableStreamAsyncIterator.prototype.constructor;

// ---- WritableStream ----
const kClose = Symbol('close');  // in the queue: the stream closes after the chunks before it
class WritableStream {
    constructor(underlyingSink = undefined, strategy = undefined) {
        const sink = dictionary(underlyingSink, 'WritableStream', 'first argument');
        const queuing = dictionary(strategy, 'WritableStream', 'second argument, if any');
        const mark = highWaterMarkOf(queuing, 1), size = sizeOf(queuing), what = "underlying sink's";
        const abort = member(sink, 'abort', what), close = member(sink, 'close', what), start = member(sink, 'start', what);
        if (sink.type !== undefined) throw new RangeError("The underlying sink's 'type' property is reserved and must not be present");
        initWritable(this, mark);
        const c = setUpWritable(this, sink, member(sink, 'write', what), close, abort, mark, size);
        startWritable(c, start === undefined ? undefined : start.call(sink, c));
    }
    get locked() { return this._writer !== undefined; }
    abort(reason = undefined) {
        if (this._writer !== undefined) return rejected(stateError('Cannot abort a locked WritableStream'));
        return writableStreamAbort(this, reason);
    }
    close() {
        if (this._writer !== undefined) return rejected(stateError('Cannot close a locked WritableStream'));
        return writableStreamClose(this);
    }
    getWriter() { return new WritableStreamDefaultWriter(this); }
    get [Symbol.toStringTag]() { return 'WritableStream'; }
}
enumerable(WritableStream, 'locked', 'abort', 'close', 'getWriter');
shown(WritableStream, (s) => ({ locked: s.locked, state: s[kState] }));

function writableCloseQueuedOrInFlight(s) { return s._closeRequest !== undefined || s._inFlightCloseRequest !== undefined; }
function writableHasOperationInFlight(s) { return s._inFlightWriteRequest !== undefined || s._inFlightCloseRequest !== undefined; }

function writableStreamAbort(stream, reason) {
    if (stream[kState] === 'closed' || stream[kState] === 'errored') return Promise.resolve(undefined);
    controllerAbort(stream._controller).abort(reason);
    const state = stream[kState];
    if (state === 'closed' || state === 'errored') return Promise.resolve(undefined);
    if (stream._pendingAbortRequest !== undefined) return stream._pendingAbortRequest.promise;
    const r = Promise.withResolvers(), wasAlreadyErroring = state === 'erroring';
    if (wasAlreadyErroring) reason = undefined;
    stream._pendingAbortRequest = { promise: r.promise, resolve: r.resolve, reject: r.reject, reason, wasAlreadyErroring };
    if (!wasAlreadyErroring) writableStreamStartErroring(stream, reason);
    return r.promise;
}
function writableStreamClose(stream) {
    if (writableCloseQueuedOrInFlight(stream)) return rejected(stateError('Cannot close a WritableStream that is already closing'));
    const state = stream[kState];
    if (state === 'closed' || state === 'errored') return rejected(stateError('Cannot close a WritableStream that is closed or errored'));
    const r = Promise.withResolvers();
    stream._closeRequest = r;
    const writer = stream._writer;
    if (writer !== undefined && stream._backpressure && state === 'writable') writer._ready.resolve();
    const c = stream._controller;
    c._queue.push(kClose);
    writableAdvanceQueueIfNeeded(c);
    return r.promise;
}
function writableStreamStartErroring(stream, reason) {
    const c = stream._controller;
    stream[kState] = 'erroring';
    stream._storedError = reason;
    const writer = stream._writer;
    if (writer !== undefined) writerRejectReady(writer, reason);
    if (!writableHasOperationInFlight(stream) && c._started) writableStreamFinishErroring(stream);
}
function writableStreamFinishErroring(stream) {
    stream[kState] = 'errored';
    stream._controller._queue = [];
    stream._controller._queueTotal = 0;
    const storedError = stream._storedError;
    for (const r of stream._writeRequests.splice(0)) r.reject(storedError);
    const abortRequest = stream._pendingAbortRequest;
    if (abortRequest === undefined) { writableRejectCloseAndClosed(stream); return; }
    stream._pendingAbortRequest = undefined;
    if (abortRequest.wasAlreadyErroring) {
        abortRequest.reject(storedError);
        writableRejectCloseAndClosed(stream);
        return;
    }
    const c = stream._controller;
    let result;
    try { if (c._abortOf !== undefined) result = c._abortOf.call(c._sink, abortRequest.reason); } catch (e) { result = rejected(e); }
    writableClearAlgorithms(c);
    after(result, () => {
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
    if (stream._writer !== undefined) stream._writer._closed.reject(stream._storedError);
}
function writableStreamDealWithRejection(stream, error) {
    if (stream[kState] === 'writable') { writableStreamStartErroring(stream, error); return; }
    writableStreamFinishErroring(stream);
}
function writableUpdateBackpressure(stream, backpressure) {
    if (backpressure === stream._backpressure) return;
    const writer = stream._writer;
    if (writer !== undefined) {
        if (backpressure) writer._ready = new Later();
        else writer._ready.resolve();
    }
    stream._backpressure = backpressure;
}

const unbound = () => stateError('Writer is not bound to a WritableStream');
class WritableStreamDefaultWriter {
    constructor(stream) {
        if (!(stream instanceof WritableStream)) throw new TypeError('WritableStreamDefaultWriter constructor requires a WritableStream as its first argument');
        if (stream._writer !== undefined) throw stateError('WritableStream is locked');
        this._stream = stream;
        stream._writer = this;
        const state = stream[kState];
        this._ready = new Later();
        this._closed = new Later();
        if (state === 'writable') {
            if (writableCloseQueuedOrInFlight(stream) || !stream._backpressure) this._ready.resolve();
        } else if (state === 'erroring') {
            this._ready.reject(stream._storedError);
        } else if (state === 'closed') {
            this._ready.resolve();
            this._closed.resolve();
        } else {
            this._ready.reject(stream._storedError);
            this._closed.reject(stream._storedError);
        }
    }
    get closed() { return this._closed.promise; }
    get ready() { return this._ready.promise; }
    get desiredSize() {
        const stream = this._stream;
        if (stream === undefined) throw unbound();
        const state = stream[kState];
        if (state === 'errored' || state === 'erroring') return null;
        return state === 'closed' ? 0 : stream._controller._strategyHWM - stream._controller._queueTotal;
    }
    abort(reason = undefined) {
        if (this._stream === undefined) return rejected(unbound());
        return writableStreamAbort(this._stream, reason);
    }
    close() {
        if (this._stream === undefined) return rejected(unbound());
        return writableStreamClose(this._stream);
    }
    releaseLock() {
        const stream = this._stream;
        if (stream === undefined) return;
        const e = stateError('Writer has been released');
        writerRejectReady(this, e);
        if (this._closed.settled !== 0) this._closed = new Later();
        this._closed.reject(e);
        stream._writer = undefined;
        this._stream = undefined;
    }
    write(chunk = undefined) {
        const stream = this._stream;
        if (stream === undefined) return rejected(unbound());
        const c = stream._controller;
        let size = 1;
        if (c._size !== null) {
            try { size = chunkSize(c._size, chunk); } catch (e) { if (stream[kState] === 'writable') writableControllerError(c, e); }
            if (stream !== this._stream) return rejected(unbound());
        }
        const state = stream[kState];
        if (state === 'errored') return rejected(stream._storedError);
        if (state === 'closed' || writableCloseQueuedOrInFlight(stream)) return rejected(new TypeError('Cannot write to a WritableStream that is closing or closed'));
        if (state === 'erroring') return rejected(stream._storedError);
        const r = Promise.withResolvers();
        stream._writeRequests.push(r);
        c._queue.push(chunk);
        if (c._size !== null) (c._sizes === null ? c._sizes = [] : c._sizes).push(size);
        c._queueTotal += size;
        writableUpdateBackpressure(stream, c._strategyHWM - c._queueTotal <= 0);
        writableAdvanceQueueIfNeeded(c);
        return r.promise;
    }
    get [Symbol.toStringTag]() { return 'WritableStreamDefaultWriter'; }
}
enumerable(WritableStreamDefaultWriter, 'closed', 'desiredSize', 'ready', 'abort', 'close', 'releaseLock', 'write');
shown(WritableStreamDefaultWriter, (w) => ({ stream: w._stream, close: w.closed, ready: w.ready, desiredSize: w._stream === undefined ? undefined : w.desiredSize }));
function writerRejectReady(writer, error) {
    if (writer._ready.settled !== 0) writer._ready = failedLater(error);
    else writer._ready.reject(error);
}

class WritableStreamDefaultController {
    constructor(key) {
        if (key !== kCreate) throw illegal();
        this._stream = undefined;
        this._queue = [];
        this._sizes = null;  // of the chunks in the queue, when the program counts them; else each is one
        this._queueTotal = 0;
        this._started = false;
        this._strategyHWM = 0;
        this._size = null;
        this._abortController = null;  // made when the signal is asked for, or at an abort
        this._sink = undefined;
        this._writeOf = this._closeOf = this._abortOf = undefined;
        this._wrote = this._writeFailed = null;  // what follows a write, made at the first
    }
    get signal() { return controllerAbort(this).signal; }
    error(e = undefined) {
        if (this._stream[kState] === 'writable') writableControllerError(this, e);
    }
    get [Symbol.toStringTag]() { return 'WritableStreamDefaultController'; }
}
enumerable(WritableStreamDefaultController, 'signal', 'error');
shown(WritableStreamDefaultController, (c) => ({ stream: c._stream }));
function controllerAbort(c) {
    if (c._abortController === null) c._abortController = new (require('web/events').AbortController)();
    return c._abortController;
}
function initWritable(stream, hwm) {
    stream[kState] = 'writable';
    stream._storedError = undefined;
    stream._writer = undefined;
    stream._inFlightWriteRequest = undefined;
    stream._closeRequest = undefined;
    stream._inFlightCloseRequest = undefined;
    stream._pendingAbortRequest = undefined;
    stream._writeRequests = [];
    stream._backpressure = hwm <= 0;
    stream._controller = undefined;
}
/// The controller of a new stream, which `startWritable` starts.
function setUpWritable(stream, sink, write, close, abort, hwm, size) {
    const c = new WritableStreamDefaultController(kCreate);
    c._stream = stream;
    c._strategyHWM = hwm;
    c._size = size;
    c._sink = sink;
    c._writeOf = write;
    c._closeOf = close;
    c._abortOf = abort;
    stream._controller = c;
    return c;
}
function startWritable(c, result) {
    after(result, () => {
        c._started = true;
        writableAdvanceQueueIfNeeded(c);
    }, (e) => {
        c._started = true;
        writableStreamDealWithRejection(c._stream, e);
    });
}
function writableClearAlgorithms(c) {
    c._sink = c._writeOf = c._closeOf = c._abortOf = undefined;
    c._size = null;
}
function writableControllerError(c, e) {
    const abort = c._abortOf, sink = c._sink;
    writableStreamStartErroring(c._stream, e);
    if (c._stream[kState] === 'erroring') { c._abortOf = abort; c._sink = sink; }
}
function writableAdvanceQueueIfNeeded(c) {
    const stream = c._stream;
    if (!c._started || stream._inFlightWriteRequest !== undefined) return;
    if (stream[kState] === 'erroring') { writableStreamFinishErroring(stream); return; }
    if (c._queue.length === 0) return;
    if (c._queue[0] === kClose) { writableProcessClose(c); return; }
    stream._inFlightWriteRequest = stream._writeRequests.shift();
    if (c._wrote === null) {
        c._wrote = () => {
            const request = stream._inFlightWriteRequest;
            stream._inFlightWriteRequest = undefined;
            request.resolve(undefined);
            c._queue.shift();
            c._queueTotal = c._sizes === null ? c._queueTotal - 1 : Math.max(0, c._queueTotal - c._sizes.shift());
            if (!writableCloseQueuedOrInFlight(stream) && stream[kState] === 'writable')
                writableUpdateBackpressure(stream, c._strategyHWM - c._queueTotal <= 0);
            writableAdvanceQueueIfNeeded(c);
        };
        c._writeFailed = (e) => {
            if (stream[kState] === 'writable') writableClearAlgorithms(c);
            const request = stream._inFlightWriteRequest;
            stream._inFlightWriteRequest = undefined;
            request.reject(e);
            writableStreamDealWithRejection(stream, e);
        };
    }
    let result;
    try { if (c._writeOf !== undefined) result = c._writeOf.call(c._sink, c._queue[0], c); } catch (e) { result = rejected(e); }
    after(result, c._wrote, c._writeFailed);
}
function writableProcessClose(c) {
    const stream = c._stream;
    c._queue.shift();
    stream._inFlightCloseRequest = stream._closeRequest;
    stream._closeRequest = undefined;
    let result;
    try { if (c._closeOf !== undefined) result = c._closeOf.call(c._sink); } catch (e) { result = rejected(e); }
    writableClearAlgorithms(c);
    after(result, () => {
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
        if (stream._writer !== undefined) stream._writer._closed.resolve();
    }, (e) => {
        stream._inFlightCloseRequest.reject(e);
        stream._inFlightCloseRequest = undefined;
        if (stream._pendingAbortRequest !== undefined) {
            stream._pendingAbortRequest.reject(e);
            stream._pendingAbortRequest = undefined;
        }
        writableStreamDealWithRejection(stream, e);
    });
}

// ---- pipeTo ----
/// One pipe: also the request that reads for it.
class Pipe {
    constructor(source, dest, options) {
        this._source = source;
        this._dest = dest;
        this._options = options;
        this._reader = source.getReader();
        this._writer = dest.getWriter();
        this._shuttingDown = false;
        this._finalized = false;
        this._currentWrite = null;
        this._value = undefined;
        this._result = Promise.withResolvers();
        this._abort = null;
        source._disturbed = true;
        this._next = () => { if (!this._shuttingDown) readerRead(this._reader, this); };
        this._write = () => {
            // (A chunk that was read when the shutdown began is written, and the shutdown waits.)
            if (this._finalized) return;
            const value = this._value;
            this._value = undefined;
            this._currentWrite = markHandled(this._writer.write(value));
            this._loop();
        };
    }
    run() {
        const { signal } = this._options, source = this._source, dest = this._dest;
        if (signal !== undefined) {
            this._abort = () => this._aborted(signal);
            if (signal.aborted) { this._abort(); return this._result.promise; }
            signal.addEventListener('abort', this._abort, { once: true });
        }
        if (source[kState] === 'errored') this._sourceFailed(source._storedError);
        else if (dest[kState] === 'errored' || dest[kState] === 'erroring') this._destFailed(dest._storedError);
        else if (source[kState] === 'closed') this._sourceClosed();
        else if (writableCloseQueuedOrInFlight(dest) || dest[kState] === 'closed') this._destFailed(new TypeError('The destination is closed'));
        this._reader.closed.then(() => { if (!this._shuttingDown) this._sourceClosed(); }, (e) => { if (!this._shuttingDown) this._sourceFailed(e); });
        this._writer.closed.then(undefined, (e) => { if (!this._shuttingDown) this._destFailed(e); });
        this._loop();
        return this._result.promise;
    }
    /// Reads once the destination has room.
    _loop() {
        if (this._shuttingDown) return;
        const ready = this._writer._ready;
        if (ready.settled === 1) readerRead(this._reader, this);
        else ready.promise.then(this._next, ignore);
    }
    chunk(value) {
        this._value = value;
        queueMicrotask(this._write);
    }
    close() {}
    error() {}
    _finalize(isError, error) {
        this._finalized = true;
        this._writer.releaseLock();
        this._reader.releaseLock();
        if (this._abort !== null) this._options.signal.removeEventListener('abort', this._abort);
        if (isError) this._result.reject(error);
        else this._result.resolve(undefined);
    }
    /// Ends the pipe after the writes that go on, with `action` (a function that gives a promise) before.
    _shutdown(action, isError, error) {
        if (this._shuttingDown) return;
        this._shuttingDown = true;
        const written = () => {
            const w = this._currentWrite;
            if (w === null) return Promise.resolve(undefined);
            const again = () => (w !== this._currentWrite ? written() : undefined);
            return w.then(again, again);
        };
        const go = () => {
            if (action === null) this._finalize(isError, error);
            else action().then(() => this._finalize(isError, error), (e) => this._finalize(true, e));
        };
        if (this._dest[kState] === 'writable' && !writableCloseQueuedOrInFlight(this._dest)) written().then(go);
        else go();
    }
    _aborted(signal) {
        const error = signal.reason, source = this._source, dest = this._dest, { preventAbort, preventCancel } = this._options;
        const actions = [];
        if (!preventAbort) actions.push(() => (dest[kState] === 'writable' ? writableStreamAbort(dest, error) : Promise.resolve(undefined)));
        if (!preventCancel) actions.push(() => (source[kState] === 'readable' ? readableStreamCancel(source, error) : Promise.resolve(undefined)));
        this._shutdown(() => Promise.all(actions.map((a) => a())), true, error);
    }
    // Errors and closings, as they happen.
    _sourceFailed(e) { this._shutdown(this._options.preventAbort ? null : () => writableStreamAbort(this._dest, e), true, e); }
    _destFailed(e) { this._shutdown(this._options.preventCancel ? null : () => readableStreamCancel(this._source, e), true, e); }
    _sourceClosed() {
        this._shutdown(this._options.preventClose ? null : () => {
            // (WritableStreamDefaultWriterCloseWithErrorPropagation)
            const dest = this._dest, state = dest[kState];
            if (state === 'closed' || writableCloseQueuedOrInFlight(dest)) return Promise.resolve(undefined);
            return state === 'errored' ? rejected(dest._storedError) : writableStreamClose(dest);
        }, false, undefined);
    }
}
function pipeTo(source, dest, options) { return new Pipe(source, dest, options).run(); }

// ---- TransformStream ----
// Its two sides: streams that no program gave a source or a sink.
function BareReadable() { initReadable(this); }
BareReadable.prototype = ReadableStream.prototype;
function BareWritable(hwm) { initWritable(this, hwm); }
BareWritable.prototype = WritableStream.prototype;
class TransformStream {
    constructor(transformer = undefined, writableStrategy = undefined, readableStrategy = undefined) {
        const t = dictionary(transformer, 'TransformStream', 'first argument');
        const forWritable = dictionary(writableStrategy, 'TransformStream', 'second argument, if any'), forReadable = dictionary(readableStrategy, 'TransformStream', 'third argument, if any');
        const what = "transformer's", cancel = member(t, 'cancel', what), flush = member(t, 'flush', what);
        if (t.readableType !== undefined) throw new RangeError("The transformer's 'readableType' property is reserved and must not be present");
        const start = member(t, 'start', what), transform = member(t, 'transform', what);
        if (t.writableType !== undefined) throw new RangeError("The transformer's 'writableType' property is reserved and must not be present");
        const readableHWM = highWaterMarkOf(forReadable, 0), readableSize = sizeOf(forReadable), writableHWM = highWaterMarkOf(forWritable, 1), writableSize = sizeOf(forWritable);
        const controller = new TransformStreamDefaultController(kCreate);
        controller._stream = this;
        controller._transformer = t;
        controller._transformOf = transform;
        controller._flushOf = flush;
        controller._cancelOf = cancel;
        this._controller = controller;
        this._backpressure = true;
        this._backpressureChange = new Later();
        this._finish = undefined;  // the promise of a cancel, an abort or a close that began
        const writable = this._writable = new BareWritable(writableHWM);
        const w = setUpWritable(writable, this, transformWrite, transformClose, transformAbort, writableHWM, writableSize);
        const readable = this._readable = new BareReadable();
        const r = readable._controller = new ReadableStreamDefaultController(kCreate);
        r._stream = readable;
        r._strategyHWM = readableHWM;
        r._size = readableSize;
        r._source = this;
        r._pullOf = transformPull;
        r._cancelOf = transformCancel;
        let result = start === undefined ? undefined : start.call(t, controller);
        // Both sides start when the transformer has.
        if (isObject(result)) result = Promise.resolve(result);
        startWritable(w, result);
        startController(r, result);
    }
    get readable() { return this._readable; }
    get writable() { return this._writable; }
    get [Symbol.toStringTag]() { return 'TransformStream'; }
}
enumerable(TransformStream, 'readable', 'writable');
shown(TransformStream, (t) => ({ readable: t._readable, writable: t._writable, backpressure: t._backpressure }));
function setBackpressure(ts, backpressure) {
    ts._backpressureChange.resolve();
    ts._backpressureChange = new Later();
    ts._backpressure = backpressure;
}
function transformError(ts, e) {
    controllerError(ts._readable._controller, e);
    transformErrorWritable(ts, e);
}
function transformErrorWritable(ts, e) {
    clearTransformer(ts._controller);
    const ws = ts._writable;
    if (ws[kState] === 'writable') writableControllerError(ws._controller, e);
    if (ts._backpressure) setBackpressure(ts, false);
}
function clearTransformer(c) { c._transformer = c._transformOf = c._flushOf = c._cancelOf = undefined; }
/// What the program's function gave, or a promise that fails with what it threw.
function called(f, t, a, b) {
    if (f === undefined) return undefined;
    try { return f.call(t, a, b); } catch (e) { return rejected(e); }
}
// The sink of the writable side and the source of the readable one; `this` is the TransformStream.
function transformWrite(chunk) {
    if (!this._backpressure) return transformChunk(this, chunk);
    return this._backpressureChange.promise.then(() => {
        const ws = this._writable;
        if (ws[kState] === 'erroring') throw ws._storedError;
        return transformChunk(this, chunk);
    });
}
function transformChunk(ts, chunk) {
    const c = ts._controller;
    let result;
    try {
        if (c._transformOf === undefined) c.enqueue(chunk);
        else result = c._transformOf.call(c._transformer, chunk, c);
    } catch (e) { result = rejected(e); }
    if (!isObject(result)) return kResolved;
    return Promise.resolve(result).then(ignore, (e) => { transformError(ts, e); throw e; });
}
const kResolved = Promise.resolve(undefined);
function transformClose() {
    if (this._finish !== undefined) return this._finish;
    const c = this._controller, r = this._readable;
    const f = Promise.withResolvers();
    this._finish = f.promise;
    const result = called(c._flushOf, c._transformer, c);
    clearTransformer(c);
    after(result, () => {
        if (r[kState] === 'errored') { f.reject(r._storedError); return; }
        if (canCloseOrEnqueue(r._controller)) closeController(r._controller);
        f.resolve(undefined);
    }, (e) => {
        controllerError(r._controller, e);
        f.reject(e);
    });
    return f.promise;
}
function transformAbort(reason) {
    if (this._finish !== undefined) return this._finish;
    const c = this._controller, r = this._readable;
    const f = Promise.withResolvers();
    this._finish = f.promise;
    const result = called(c._cancelOf, c._transformer, reason);
    clearTransformer(c);
    after(result, () => {
        if (r[kState] === 'errored') { f.reject(r._storedError); return; }
        controllerError(r._controller, reason);
        f.resolve(undefined);
    }, (e) => {
        controllerError(r._controller, e);
        f.reject(e);
    });
    return f.promise;
}
function transformPull() {
    setBackpressure(this, false);
    return this._backpressureChange.promise;
}
function transformCancel(reason) {
    if (this._finish !== undefined) return this._finish;
    const c = this._controller, ws = this._writable;
    const f = Promise.withResolvers();
    this._finish = f.promise;
    const result = called(c._cancelOf, c._transformer, reason);
    clearTransformer(c);
    after(result, () => {
        if (ws[kState] === 'errored') { f.reject(ws._storedError); return; }
        if (ws[kState] === 'writable') writableControllerError(ws._controller, reason);
        if (this._backpressure) setBackpressure(this, false);
        f.resolve(undefined);
    }, (e) => {
        if (ws[kState] === 'writable') writableControllerError(ws._controller, e);
        if (this._backpressure) setBackpressure(this, false);
        f.reject(e);
    });
    return f.promise;
}
class TransformStreamDefaultController {
    constructor(key) {
        if (key !== kCreate) throw illegal();
        this._stream = undefined;
        this._transformer = this._transformOf = this._flushOf = this._cancelOf = undefined;
    }
    get desiredSize() { return desiredSizeOf(this._stream._readable._controller); }
    enqueue(chunk = undefined) {
        const ts = this._stream, rc = ts._readable._controller;
        if (!canCloseOrEnqueue(rc)) throw new TypeError('Cannot enqueue a chunk into a TransformStream whose readable side is closed or has already requested close');
        try { enqueueChunk(rc, chunk); } catch (e) { transformErrorWritable(ts, e); throw ts._readable._storedError; }
        const backpressure = !shouldCallPull(rc);
        if (backpressure !== ts._backpressure) setBackpressure(ts, true);
    }
    error(reason = undefined) { transformError(this._stream, reason); }
    terminate() {
        const ts = this._stream, rc = ts._readable._controller;
        if (canCloseOrEnqueue(rc)) closeController(rc);
        transformErrorWritable(ts, new TypeError('The TransformStream has been terminated'));
    }
    get [Symbol.toStringTag]() { return 'TransformStreamDefaultController'; }
}
enumerable(TransformStreamDefaultController, 'desiredSize', 'enqueue', 'error', 'terminate');
shown(TransformStreamDefaultController, (c) => ({ stream: c._stream }));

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

enumerable(TextEncoderStream, 'encoding');
enumerable(TextDecoderStream, 'encoding', 'fatal', 'ignoreBOM');
shown(TextEncoderStream, (s) => ({ encoding: s.encoding, readable: s.readable, writable: s.writable }));
shown(TextDecoderStream, (s) => ({ encoding: s.encoding, fatal: s.fatal, ignoreBOM: s.ignoreBOM, readable: s.readable, writable: s.writable }));

module.exports = {
    ReadableStream, ReadableStreamDefaultReader, ReadableStreamBYOBReader, ReadableStreamDefaultController,
    ReadableByteStreamController, ReadableStreamBYOBRequest, WritableStream, WritableStreamDefaultWriter,
    WritableStreamDefaultController, TransformStream, TransformStreamDefaultController, CountQueuingStrategy,
    ByteLengthQueuingStrategy, TextEncoderStream, TextDecoderStream, readAll, chunksOf, finish, isDisturbed: (s) => s._disturbed,
};
