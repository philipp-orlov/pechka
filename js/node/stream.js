// node:stream: Readable, Writable, Duplex, Transform, PassThrough, pipeline, finished. Node's semantics: buffering to
// highWaterMark, flowing and paused modes, backpressure ('drain'), object mode, destroy with error, autoDestroy, and
// async iteration.
'use strict';

const EE = require('node/events');
const { tick, emit0, emit1 } = internal;

const kDestroyed = Symbol('destroyed');

function getHighWaterMark(options, key, objectMode) {
    const hwm = options && (options.highWaterMark !== undefined ? options.highWaterMark : options[key]);
    if (hwm !== undefined && hwm !== null) {
        if (!Number.isInteger(hwm) || hwm < 0) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE(key, hwm);
        return hwm;
    }
    return objectMode ? defaultObjectHwm : defaultHwm;
}
let defaultHwm = 64 * 1024, defaultObjectHwm = 16;  // stream.setDefaultHighWaterMark changes them

function errorCode(Base, code, message) {
    const e = new Base(message);
    e.code = code;
    return e;
}
const ERR_STREAM_PUSH_AFTER_EOF = () => errorCode(Error, 'ERR_STREAM_PUSH_AFTER_EOF', 'stream.push() after EOF');
const ERR_STREAM_WRITE_AFTER_END = () => errorCode(Error, 'ERR_STREAM_WRITE_AFTER_END', 'write after end');
const ERR_STREAM_DESTROYED = (m) => errorCode(Error, 'ERR_STREAM_DESTROYED', `Cannot call ${m} after a stream was destroyed`);
const ERR_STREAM_PREMATURE_CLOSE = () => errorCode(Error, 'ERR_STREAM_PREMATURE_CLOSE', 'Premature close');
const ERR_METHOD_NOT_IMPLEMENTED = (m) => errorCode(Error, 'ERR_METHOD_NOT_IMPLEMENTED', `The ${m} method is not implemented`);
const ERR_MULTIPLE_CALLBACK = () => errorCode(Error, 'ERR_MULTIPLE_CALLBACK', 'Callback called multiple times');
const ERR_STREAM_NULL_VALUES = () => errorCode(TypeError, 'ERR_STREAM_NULL_VALUES', 'May not write null values to stream');
const ERR_INVALID_CHUNK = (chunk) => errorCode(TypeError, 'ERR_INVALID_ARG_TYPE',
    `The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received ${chunk === null ? 'null' : typeof chunk}`);
function abortError(cause) {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    e.code = 'ABORT_ERR';
    if (cause !== undefined) e.cause = cause;
    return e;
}

function toBuffer(chunk, encoding) {
    if (typeof chunk === 'string') return Buffer.from(chunk, encoding);
    if (chunk instanceof Buffer) return chunk;
    if (ArrayBuffer.isView(chunk)) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return chunk;
}
function isChunk(chunk) { return typeof chunk === 'string' || ArrayBuffer.isView(chunk); }

// ---- Stream (the legacy base) ----
function Stream(opts) { EE.call(this, opts); }
Object.setPrototypeOf(Stream.prototype, EE.prototype);
Object.setPrototypeOf(Stream, EE);
Stream.prototype.pipe = function pipe(dest, options) {
    const source = this;
    source.on('data', (chunk) => { if (dest.writable && dest.write(chunk) === false && source.pause) source.pause(); });
    dest.on('drain', () => { if (source.readable && source.resume) source.resume(); });
    if (!options || options.end !== false) source.on('end', () => dest.end());
    dest.emit('pipe', source);
    return dest;
};

// ---- destroy, shared ----
function destroyImpl(stream, err, cb) {
    const r = stream._readableState, w = stream._writableState;
    if ((r && r.destroyed) || (w && w.destroyed)) {
        if (typeof cb === 'function') cb();
        return stream;
    }
    if (err) {
        if (r && !r.errored) r.errored = err;
        if (w && !w.errored) w.errored = err;
    }
    if (r) r.destroyed = true;
    if (w) w.destroyed = true;
    const done = (e) => {
        if (e) {
            if (r && !r.errored) r.errored = e;
            if (w && !w.errored) w.errored = e;
        }
        if (r) r.closed = true;
        if (w) w.closed = true;
        if (typeof cb === 'function') cb(e);
        tick(destroyed, stream, e);
    };
    try {
        stream._destroy(err || null, done);
    } catch (e) {
        done(e);
    }
    return stream;
}

function destroyed(stream, e) {
    const r = stream._readableState, w = stream._writableState;
    // (What _destroy gave: it may keep the error to itself.)
    if (e && !((r && r.errorEmitted) || (w && w.errorEmitted))) {
        if (r) r.errorEmitted = true;
        if (w) w.errorEmitted = true;
        stream.emit('error', e);
    }
    if ((r && r.emitClose !== false) || (w && w.emitClose !== false)) {
        if (r) r.closeEmitted = true;
        if (w) w.closeEmitted = true;
        emit0(stream, 'close');
    }
}

function errorOrDestroy(stream, err) {
    const r = stream._readableState, w = stream._writableState;
    if ((r && r.destroyed) || (w && w.destroyed)) return;
    if ((r && r.autoDestroy) || (w && w.autoDestroy)) stream.destroy(err);
    else if (err) {
        if (r) r.errored = err;
        if (w) w.errored = err;
        process.nextTick(() => stream.emit('error', err));
    }
}

// ---- Readable ----
// The states of a stream have their flags in one number, so that a stream is made fast. What few streams have is in an
// object of its own, made when the first of it is set; until then it is the one that says what the others have.
const kState = Symbol('kState'), kRare = Symbol('kRare');
const kObjectMode = 1 << 0, kEnded = 1 << 1, kConstructed = 1 << 2, kSync = 1 << 3, kErrorEmitted = 1 << 4, kEmitClose = 1 << 5,
    kAutoDestroy = 1 << 6, kIsDestroyed = 1 << 7, kClosed = 1 << 8, kCloseEmitted = 1 << 9, kErrored = 1 << 24;
const kEndEmitted = 1 << 10, kReading = 1 << 11, kNeedReadable = 1 << 12, kEmittedReadable = 1 << 13, kReadableListening = 1 << 14,
    kResumeScheduled = 1 << 15, kReadingMore = 1 << 16, kDataEmitted = 1 << 17, kMultiAwaitDrain = 1 << 18, kEnding = 1 << 19,
    kHasFlowing = 1 << 20, kFlowing = 1 << 21, kHasPaused = 1 << 22, kPaused = 1 << 23;
const kFinalCalled = 1 << 10, kNeedDrain = 1 << 11, kWriteEnding = 1 << 12, kFinished = 1 << 13, kDecodeStrings = 1 << 14, kWriting = 1 << 15,
    kBufferProcessing = 1 << 16, kPrefinished = 1 << 17, kAllBuffers = 1 << 18, kAllNoop = 1 << 19;
function rareOf(state, none) {
    if (state[kRare] === none) state[kRare] = { ...none };
    return state[kRare];
}
function sharedFlags(options) {
    let flags = kConstructed | kSync | kEmitClose | kAutoDestroy;
    if (options) {
        if (options.objectMode) flags |= kObjectMode;
        if (options.emitClose === false) flags &= ~kEmitClose;
        if (options.autoDestroy === false) flags &= ~kAutoDestroy;
    }
    return flags;
}

const kReadableRare = { errored: null, defaultEncoding: 'utf8', decoder: null, encoding: null, reader: null };  // reader: the iteration under way
class ReadableState {
    constructor(options, stream, isDuplex) {
        let flags = sharedFlags(options);
        if (isDuplex && options && options.readableObjectMode) flags |= kObjectMode;
        this.highWaterMark = getHighWaterMark(options, isDuplex ? 'readableHighWaterMark' : 'highWaterMark', (flags & kObjectMode) !== 0);
        this.buffer = [];
        this.length = 0;
        this.pipes = [];
        this.awaitDrainWriters = null;
        this[kState] = flags;
        this[kRare] = kReadableRare;
        if (options) {
            if (options.defaultEncoding) this.defaultEncoding = options.defaultEncoding;
            if (options.encoding) {
                const { StringDecoder } = require('node/string_decoder');
                this.decoder = new StringDecoder(options.encoding);
                this.encoding = options.encoding;
            }
        }
    }
    get flowing() { return (this[kState] & kHasFlowing) !== 0 ? (this[kState] & kFlowing) !== 0 : null; }
    set flowing(value) { this[kState] = (this[kState] & ~(kHasFlowing | kFlowing)) | (value === null || value === undefined ? 0 : value ? kHasFlowing | kFlowing : kHasFlowing); }
    get paused() { return (this[kState] & kHasPaused) !== 0 ? (this[kState] & kPaused) !== 0 : null; }
    set paused(value) { this[kState] = (this[kState] & ~(kHasPaused | kPaused)) | (value === null || value === undefined ? 0 : value ? kHasPaused | kPaused : kHasPaused); }
    get objectMode() { return (this[kState] & kObjectMode) !== 0; }
    set objectMode(value) { this[kState] = value ? this[kState] | kObjectMode : this[kState] & ~kObjectMode; }
    get ended() { return (this[kState] & kEnded) !== 0; }
    set ended(value) { this[kState] = value ? this[kState] | kEnded : this[kState] & ~kEnded; }
    get constructed() { return (this[kState] & kConstructed) !== 0; }
    set constructed(value) { this[kState] = value ? this[kState] | kConstructed : this[kState] & ~kConstructed; }
    get sync() { return (this[kState] & kSync) !== 0; }
    set sync(value) { this[kState] = value ? this[kState] | kSync : this[kState] & ~kSync; }
    get errorEmitted() { return (this[kState] & kErrorEmitted) !== 0; }
    set errorEmitted(value) { this[kState] = value ? this[kState] | kErrorEmitted : this[kState] & ~kErrorEmitted; }
    get emitClose() { return (this[kState] & kEmitClose) !== 0; }
    set emitClose(value) { this[kState] = value ? this[kState] | kEmitClose : this[kState] & ~kEmitClose; }
    get autoDestroy() { return (this[kState] & kAutoDestroy) !== 0; }
    set autoDestroy(value) { this[kState] = value ? this[kState] | kAutoDestroy : this[kState] & ~kAutoDestroy; }
    get destroyed() { return (this[kState] & kIsDestroyed) !== 0; }
    set destroyed(value) { this[kState] = value ? this[kState] | kIsDestroyed : this[kState] & ~kIsDestroyed; }
    get closed() { return (this[kState] & kClosed) !== 0; }
    set closed(value) { this[kState] = value ? this[kState] | kClosed : this[kState] & ~kClosed; }
    get closeEmitted() { return (this[kState] & kCloseEmitted) !== 0; }
    set closeEmitted(value) { this[kState] = value ? this[kState] | kCloseEmitted : this[kState] & ~kCloseEmitted; }
    get endEmitted() { return (this[kState] & kEndEmitted) !== 0; }
    set endEmitted(value) { this[kState] = value ? this[kState] | kEndEmitted : this[kState] & ~kEndEmitted; }
    get reading() { return (this[kState] & kReading) !== 0; }
    set reading(value) { this[kState] = value ? this[kState] | kReading : this[kState] & ~kReading; }
    get needReadable() { return (this[kState] & kNeedReadable) !== 0; }
    set needReadable(value) { this[kState] = value ? this[kState] | kNeedReadable : this[kState] & ~kNeedReadable; }
    get emittedReadable() { return (this[kState] & kEmittedReadable) !== 0; }
    set emittedReadable(value) { this[kState] = value ? this[kState] | kEmittedReadable : this[kState] & ~kEmittedReadable; }
    get readableListening() { return (this[kState] & kReadableListening) !== 0; }
    set readableListening(value) { this[kState] = value ? this[kState] | kReadableListening : this[kState] & ~kReadableListening; }
    get resumeScheduled() { return (this[kState] & kResumeScheduled) !== 0; }
    set resumeScheduled(value) { this[kState] = value ? this[kState] | kResumeScheduled : this[kState] & ~kResumeScheduled; }
    get readingMore() { return (this[kState] & kReadingMore) !== 0; }
    set readingMore(value) { this[kState] = value ? this[kState] | kReadingMore : this[kState] & ~kReadingMore; }
    get dataEmitted() { return (this[kState] & kDataEmitted) !== 0; }
    set dataEmitted(value) { this[kState] = value ? this[kState] | kDataEmitted : this[kState] & ~kDataEmitted; }
    get multiAwaitDrain() { return (this[kState] & kMultiAwaitDrain) !== 0; }
    set multiAwaitDrain(value) { this[kState] = value ? this[kState] | kMultiAwaitDrain : this[kState] & ~kMultiAwaitDrain; }
    get ending() { return (this[kState] & kEnding) !== 0; }
    set ending(value) { this[kState] = value ? this[kState] | kEnding : this[kState] & ~kEnding; }
    get errored() { return this[kRare].errored; }
    set errored(value) {
        this[kState] = value ? this[kState] | kErrored : this[kState] & ~kErrored;
        if (value !== this[kRare].errored) rareOf(this, kReadableRare).errored = value;
    }
    get defaultEncoding() { return this[kRare].defaultEncoding; }
    set defaultEncoding(value) { if (value !== this[kRare].defaultEncoding) rareOf(this, kReadableRare).defaultEncoding = value; }
    get decoder() { return this[kRare].decoder; }
    set decoder(value) { if (value !== this[kRare].decoder) rareOf(this, kReadableRare).decoder = value; }
    get encoding() { return this[kRare].encoding; }
    set encoding(value) { if (value !== this[kRare].encoding) rareOf(this, kReadableRare).encoding = value; }
    get reader() { return this[kRare].reader; }
    set reader(value) { if (value !== this[kRare].reader) rareOf(this, kReadableRare).reader = value; }
}

/// Given in place of options: the subclass makes its state when it is first read (node:http's messages).
internal.lazyStream = Symbol('lazyStream');

function Readable(options) {
    if (options === internal.lazyStream) { EE.call(this); return; }
    if (new.target === undefined && !(this instanceof Readable)) return new Readable(options);
    const isDuplex = this instanceof Duplex;
    this._readableState = new ReadableState(options, this, isDuplex);
    if (options) {
        if (typeof options.read === 'function') this._read = options.read;
        if (typeof options.destroy === 'function') this._destroy = options.destroy;
        if (typeof options.construct === 'function') this._construct = options.construct;
        if (options.signal && !isDuplex) addAbortSignal(options.signal, this);
    }
    Stream.call(this, options);
    if (!isDuplex && typeof this._construct === 'function') constructStream(this);
}
Object.setPrototypeOf(Readable.prototype, Stream.prototype);
Object.setPrototypeOf(Readable, Stream);

function constructStream(stream) {
    const r = stream._readableState, w = stream._writableState;
    if (r) r.constructed = false;
    if (w) w.constructed = false;
    process.nextTick(() => {
        let called = false;
        const done = (err) => {
            if (called) return errorOrDestroy(stream, ERR_MULTIPLE_CALLBACK());
            called = true;
            if (r) r.constructed = true;
            if (w) w.constructed = true;
            if (err) return errorOrDestroy(stream, err);
            if (r && (r.flowing || r.needReadable || r.readableListening)) maybeReadMore(stream, r);
            if (w) {
                stream.emit('constructed');
                clearBuffer(stream, w);
                finishMaybe(stream, w);
            }
        };
        try { stream._construct(done); } catch (e) { done(e); }
    });
}

Readable.prototype.destroy = function destroy(err, cb) { return destroyImpl(this, err, cb); };
Readable.prototype._destroy = function _destroy(err, cb) { cb(err); };
Readable.prototype._undestroy = function _undestroy() {
    const r = this._readableState;
    r.destroyed = false; r.closed = false; r.closeEmitted = false; r.errored = null; r.errorEmitted = false;
    r.ended = false; r.endEmitted = false; r.reading = false;
};
Readable.prototype[EE.captureRejectionSymbol] = function (err) { this.destroy(err); };

Readable.prototype.push = function push(chunk, encoding) { return readableAddChunk(this, chunk, encoding, false); };
Readable.prototype.unshift = function unshift(chunk, encoding) { return readableAddChunk(this, chunk, encoding, true); };

function readableAddChunk(stream, chunk, encoding, addToFront) {
    const state = stream._readableState;
    if (chunk === null) {
        state[kState] &= ~kReading;
        onEofChunk(stream, state);
        return false;
    }
    if ((state[kState] & kObjectMode) === 0) {
        if (typeof chunk === 'string') {
            encoding = encoding || state.defaultEncoding;
            if (state.encoding !== encoding) {
                if (addToFront && state.encoding) chunk = Buffer.from(chunk, encoding).toString(state.encoding);
                else chunk = Buffer.from(chunk, encoding);
            }
        } else if (chunk instanceof Uint8Array) {
            if (!(chunk instanceof Buffer)) chunk = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        } else if (chunk !== undefined) {
            errorOrDestroy(stream, ERR_INVALID_CHUNK(chunk));
            return false;
        }
        // Nothing to add, but the read is over.
        if (chunk !== undefined && chunk.length === 0 && !addToFront && (state[kState] & (kEnded | kIsDestroyed)) === 0) {
            state[kState] &= ~kReading;
            maybeReadMore(stream, state);
            return state.length < state.highWaterMark || state.length === 0;
        }
    }
    if ((state[kState] & kIsDestroyed) !== 0) return false;
    if (addToFront) {
        if (state.endEmitted) errorOrDestroy(stream, errorCode(Error, 'ERR_STREAM_UNSHIFT_AFTER_END_EVENT', 'stream.unshift() after end event'));
        else addChunk(stream, state, chunk, true);
    } else if ((state[kState] & kEnded) !== 0) {
        errorOrDestroy(stream, ERR_STREAM_PUSH_AFTER_EOF());
        return false;
    } else {
        state[kState] &= ~kReading;
        if (state[kRare] !== kReadableRare && state.decoder && !encoding && typeof chunk !== 'string') {
            chunk = state.decoder.write(chunk);
            if (state.objectMode || chunk.length !== 0) addChunk(stream, state, chunk, false);
            else maybeReadMore(stream, state);
        } else if (chunk !== undefined) {
            addChunk(stream, state, chunk, false);
        }
    }
    return (state[kState] & kEnded) === 0 && (state.length < state.highWaterMark || state.length === 0);
}

function addChunk(stream, state, chunk, addToFront) {
    if ((state[kState] & (kFlowing | kSync)) === kFlowing && state.length === 0 && stream.listenerCount('data') > 0) {
        state[kState] |= kDataEmitted;
        emit1(stream, 'data', chunk);
    } else {
        state.length += (state[kState] & kObjectMode) !== 0 ? 1 : chunk.length;
        if (addToFront) state.buffer.unshift(chunk);
        else state.buffer.push(chunk);
        if ((state[kState] & kNeedReadable) !== 0) emitReadable(stream);
    }
    maybeReadMore(stream, state);
}

function onEofChunk(stream, state) {
    if (state.ended) return;
    if (state.decoder) {
        const chunk = state.decoder.end();
        if (chunk && chunk.length) {
            state.buffer.push(chunk);
            state.length += state.objectMode ? 1 : chunk.length;
        }
    }
    state.ended = true;
    if (state.sync) emitReadable(stream);
    else {
        state.needReadable = false;
        state.emittedReadable = true;
        emitReadable_(stream);
    }
}

function emitReadable(stream) {
    const state = stream._readableState;
    state[kState] &= ~kNeedReadable;
    if ((state[kState] & kEmittedReadable) === 0) {
        state[kState] |= kEmittedReadable;
        tick(emitReadable_, stream);
    }
}
function emitReadable_(stream) {
    const state = stream._readableState;
    if ((state[kState] & (kIsDestroyed | kErrored)) === 0 && (state.length !== 0 || (state[kState] & kEnded) !== 0)) {
        emit0(stream, 'readable');
        state[kState] &= ~kEmittedReadable;
    }
    if ((state[kState] & (kFlowing | kEnded)) === 0 && state.length <= state.highWaterMark) state[kState] |= kNeedReadable;
    else state[kState] &= ~kNeedReadable;
    flow(stream);
}

function maybeReadMore(stream, state) {
    if ((state[kState] & (kReadingMore | kConstructed)) === kConstructed) {
        state[kState] |= kReadingMore;
        tick(maybeReadMore_, stream, state);
    }
}
function maybeReadMore_(stream, state) {
    while ((state[kState] & (kReading | kEnded)) === 0 && (state.length < state.highWaterMark || ((state[kState] & kFlowing) !== 0 && state.length === 0))) {
        const len = state.length;
        stream.read(0);
        if (len === state.length) break;
    }
    state[kState] &= ~kReadingMore;
}

function howMuchToRead(n, state) {
    if (n <= 0 || (state.length === 0 && (state[kState] & kEnded) !== 0)) return 0;
    if ((state[kState] & kObjectMode) !== 0) return 1;
    if (Number.isNaN(n)) return state.length ? state.buffer[0].length : 0;  // (one chunk, as Node since 26)
    if (n <= state.length) return n;
    return (state[kState] & kEnded) !== 0 ? state.length : 0;
}

Readable.prototype.read = function read(n) {
    if (n === undefined) n = NaN;
    else if (!Number.isInteger(n)) n = parseInt(n, 10);
    const state = this._readableState;
    const nOrig = n;
    if (n > state.highWaterMark) state.highWaterMark = Math.min(2 ** 30, 2 ** Math.ceil(Math.log2(n)));
    if (n !== 0) state[kState] &= ~kEmittedReadable;
    else if ((state[kState] & kNeedReadable) !== 0 && ((state.highWaterMark !== 0 ? state.length >= state.highWaterMark : state.length > 0) || (state[kState] & kEnded) !== 0)) {
        if (state.length === 0 && (state[kState] & kEnded) !== 0) endReadable(this);
        else emitReadable(this);
        return null;
    }
    n = howMuchToRead(n, state);
    if (n === 0 && (state[kState] & kEnded) !== 0) {
        if (state.length === 0) endReadable(this);
        return null;
    }
    if ((state[kState] & (kEnded | kReading | kIsDestroyed | kErrored | kConstructed)) === kConstructed &&
        ((state[kState] & kNeedReadable) !== 0 || state.length === 0 || state.length - n < state.highWaterMark)) {
        state[kState] |= state.length === 0 ? kReading | kSync | kNeedReadable : kReading | kSync;
        try {
            this._read(state.highWaterMark);
        } catch (e) {
            errorOrDestroy(this, e);
        }
        state[kState] &= ~kSync;
        if ((state[kState] & kReading) === 0) n = howMuchToRead(nOrig, state);
    }
    let ret = n > 0 ? fromList(n, state) : null;
    if (ret === null) {
        if (state.length <= state.highWaterMark) state[kState] |= kNeedReadable;
        else state[kState] &= ~kNeedReadable;
        n = 0;
    } else {
        state.length -= (state[kState] & kObjectMode) !== 0 ? 1 : n;
    }
    if (state.length === 0) {
        if ((state[kState] & kEnded) === 0) state[kState] |= kNeedReadable;
        else if (nOrig !== n) endReadable(this);
    }
    if (ret !== null && (state[kState] & (kErrorEmitted | kCloseEmitted)) === 0) {
        state[kState] |= kDataEmitted;
        emit1(this, 'data', ret);
    }
    return ret;
};

function fromList(n, state) {
    if (state.length === 0) return null;
    if ((state[kState] & kObjectMode) !== 0) return state.buffer.shift();
    if (!n || n >= state.length) {
        let ret;
        if (state.decoder) ret = state.buffer.join('');
        else if (state.buffer.length === 1) ret = state.buffer[0];
        else ret = Buffer.concat(state.buffer, state.length);
        state.buffer = [];
        return ret;
    }
    const first = state.buffer[0];
    if (n < first.length) {
        state.buffer[0] = first.slice(n);
        return first.slice(0, n);
    }
    if (n === first.length) return state.buffer.shift();
    if (state.decoder) {
        let out = '';
        while (out.length < n) {
            const s = state.buffer[0];
            const need = n - out.length;
            if (s.length <= need) { out += s; state.buffer.shift(); }
            else { out += s.slice(0, need); state.buffer[0] = s.slice(need); }
        }
        return out;
    }
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
        const b = state.buffer[0];
        const need = n - off;
        if (b.length <= need) { out.set(b, off); off += b.length; state.buffer.shift(); }
        else { out.set(b.subarray(0, need), off); off += need; state.buffer[0] = b.subarray(need); }
    }
    return out;
}

function endReadable(stream) {
    const state = stream._readableState;
    if (!state.endEmitted) {
        state.ended = true;
        if (!state.ending) {
            state.ending = true;
            tick(endReadableNT, state, stream);
        }
    }
}
function endReadableNT(state, stream) {
    state.ending = false;
    if (!state.errored && !state.closeEmitted && !state.endEmitted && state.length === 0) {
        state.endEmitted = true;
        emit0(stream, 'end');
        const w = stream._writableState;
        // A Duplex that does not allow half-open ends its writable side with its readable one (net.Socket's default).
        if (w && stream.allowHalfOpen === false && !w.ending && !w.destroyed) {
            process.nextTick(() => { if (!w.ending && !w.destroyed) stream.end(); });
            return;
        }
        const autoDestroy = !w || (w.autoDestroy && (w.finished || w.writable === false));
        if (state.autoDestroy && autoDestroy && !(w && !w.finished && stream.writable !== false && !(w.ending && w.length === 0))) stream.destroy();
        else if (state.autoDestroy && !w) stream.destroy();
    }
}

Readable.prototype._read = function _read() { throw ERR_METHOD_NOT_IMPLEMENTED('_read()'); };

Readable.prototype.setEncoding = function setEncoding(enc) {
    const { StringDecoder } = require('node/string_decoder');
    const decoder = new StringDecoder(enc);
    const state = this._readableState;
    state.decoder = decoder;
    state.encoding = decoder.encoding;
    let content = '';
    for (const chunk of state.buffer) content += decoder.write(chunk);
    state.buffer = content ? [content] : [];
    state.length = content.length;
    return this;
};

Readable.prototype.on = function on(ev, fn) {
    const res = Stream.prototype.on.call(this, ev, fn);
    const state = this._readableState;
    if (ev === 'data') {
        state.readableListening = this.listenerCount('readable') > 0;
        if (state.flowing !== false) this.resume();
    } else if (ev === 'readable') {
        if (!state.endEmitted && !state.readableListening) {
            state.readableListening = state.needReadable = true;
            state.flowing = false;
            state.emittedReadable = false;
            if (state.length) emitReadable(this);
            else if (!state.reading && !(state.ended && state.reader !== null)) tick(nReadingNextTick, this);  // (an iteration reads at once)
        }
    }
    return res;
};
Readable.prototype.addListener = Readable.prototype.on;
Readable.prototype.removeListener = function removeListener(ev, fn) {
    const res = Stream.prototype.removeListener.call(this, ev, fn);
    if (ev === 'readable') tick(updateReadableListening, this);
    return res;
};
Readable.prototype.off = Readable.prototype.removeListener;
Readable.prototype.removeAllListeners = function removeAllListeners(ev) {
    const res = Stream.prototype.removeAllListeners.apply(this, arguments);
    if (ev === 'readable' || ev === undefined) process.nextTick(updateReadableListening, this);
    return res;
};
function updateReadableListening(self) {
    const state = self._readableState;
    state.readableListening = self.listenerCount('readable') > 0;
    if (state.resumeScheduled && state.paused === false) state.flowing = true;
    else if (self.listenerCount('data') > 0) self.resume();
    else if (!state.readableListening) state.flowing = null;
}
function nReadingNextTick(self) { self.read(0); }

Readable.prototype.resume = function resume() {
    const state = this._readableState;
    if (state.destroyed) return this;
    if (!state.flowing) {
        state.flowing = !state.readableListening;
        if (!state.resumeScheduled) {
            state.resumeScheduled = true;
            tick(resume_, this, state);
        }
    }
    state.paused = false;
    return this;
};
function resume_(stream, state) {
    if (!state.reading) stream.read(0);
    state.resumeScheduled = false;
    emit0(stream, 'resume');
    flow(stream);
    if (state.flowing && !state.reading) stream.read(0);
}
Readable.prototype.pause = function pause() {
    const state = this._readableState;
    if (state.destroyed) return this;
    if (state.flowing !== false) {
        state.flowing = false;
        emit0(this, 'pause');
    }
    state.paused = true;
    return this;
};
Readable.prototype.isPaused = function isPaused() {
    const state = this._readableState;
    return state.paused === true || state.flowing === false;
};
function flow(stream) {
    const state = stream._readableState;
    while ((state[kState] & kFlowing) !== 0 && stream.read() !== null);
}

Readable.prototype.pipe = function pipe(dest, pipeOpts) {
    const src = this;
    const state = this._readableState;
    state.pipes.push(dest);
    const doEnd = (!pipeOpts || pipeOpts.end !== false) && dest !== process.stdout && dest !== process.stderr;
    const endFn = doEnd ? onend : unpipe;
    if (state.endEmitted) process.nextTick(endFn);
    else src.once('end', endFn);
    dest.on('unpipe', onunpipe);
    function onunpipe(readable, unpipeInfo) {
        if (readable === src && unpipeInfo && unpipeInfo.hasUnpiped === false) {
            unpipeInfo.hasUnpiped = true;
            cleanup();
        }
    }
    function onend() { dest.end(); }
    let ondrain;
    let cleanedUp = false;
    function cleanup() {
        dest.removeListener('close', onclose);
        dest.removeListener('finish', onfinish);
        if (ondrain) dest.removeListener('drain', ondrain);
        dest.removeListener('error', onerror);
        dest.removeListener('unpipe', onunpipe);
        src.removeListener('end', onend);
        src.removeListener('end', unpipe);
        src.removeListener('data', ondata);
        cleanedUp = true;
        if (ondrain && state.awaitDrainWriters && (!dest._writableState || dest._writableState.needDrain)) ondrain();
    }
    function pause() {
        if (!cleanedUp) {
            state.awaitDrainWriters = dest;
            state.multiAwaitDrain = false;
            src.pause();
        }
        if (!ondrain) {
            ondrain = () => {
                if (state.awaitDrainWriters === dest) state.awaitDrainWriters = null;
                if (!state.awaitDrainWriters && src.listenerCount('data')) {
                    state.flowing = true;
                    flow(src);
                }
            };
            dest.on('drain', ondrain);
        }
    }
    src.on('data', ondata);
    function ondata(chunk) {
        const ret = dest.write(chunk);
        if (ret === false) pause();
    }
    function onerror(er) {
        unpipe();
        dest.removeListener('error', onerror);
        if (dest.listenerCount('error') === 0) {
            const s = dest._writableState || dest._readableState;
            if (s && !s.errorEmitted) errorOrDestroy(dest, er);
            else dest.emit('error', er);
        }
    }
    dest.prependListener('error', onerror);
    function onclose() { dest.removeListener('finish', onfinish); unpipe(); }
    dest.once('close', onclose);
    function onfinish() { dest.removeListener('close', onclose); unpipe(); }
    dest.once('finish', onfinish);
    function unpipe() { src.unpipe(dest); }
    dest.emit('pipe', src);
    if (dest.writableNeedDrain === true) pause();
    else if (!state.flowing) src.resume();
    return dest;
};
Readable.prototype.unpipe = function unpipe(dest) {
    const state = this._readableState;
    if (state.pipes.length === 0) return this;
    if (!dest) {
        const dests = state.pipes;
        state.pipes = [];
        this.pause();
        for (const d of dests) d.emit('unpipe', this, { hasUnpiped: false });
        return this;
    }
    const i = state.pipes.indexOf(dest);
    if (i === -1) return this;
    state.pipes.splice(i, 1);
    if (state.pipes.length === 0) this.pause();
    dest.emit('unpipe', this, { hasUnpiped: false });
    return this;
};

Readable.prototype.wrap = function wrap(stream) {
    let paused = false;
    stream.on('data', (chunk) => {
        if (!this.push(chunk) && stream.pause) { paused = true; stream.pause(); }
    });
    stream.on('end', () => this.push(null));
    stream.on('error', (err) => errorOrDestroy(this, err));
    stream.on('close', () => this.destroy());
    stream.on('destroy', () => this.destroy());
    this._read = () => { if (paused && stream.resume) { paused = false; stream.resume(); } };
    return this;
};

Readable.prototype[Symbol.asyncIterator] = function () { return streamToAsyncIterator(this); };
Readable.prototype.iterator = function (options) { return streamToAsyncIterator(this, options); };
function streamToAsyncIterator(stream, options) { return new StreamIterator(stream, options); }

const kNew = 0, kOpen = 1, kDone = 2;
const kResolved = Promise.resolve();
/// An iteration of a readable. Its listeners are the same functions for every stream and find it at `state.reader`, and it
/// lets go of the stream when it is over: no cycle of references is left for the collector.
class Iteration {
    constructor(stream, options) {
        this.stream = stream;
        this.options = options;
        this.state = kNew;
        this.error = undefined;  // null once the stream ended, or what it failed with
        this.told = false;       // that is known
        this.short = false;      // of a request that needs no state yet (node:http's IncomingMessage), which gives the chunks
        this.atEnd = false;
        this.waits = null;       // { promise, resolve, reject } of the next() that waits for the stream
        this.woken = false;
        this.calls = null;       // the calls behind that one: [method, value, resolve]
        this.cleanup = null;     // of eos, for a stream that is more than a Readable
    }
}
/// What an async generator over 'readable' events would do, call by call, without one.
class StreamIterator {
    #it;
    constructor(stream, options) { this.#it = new Iteration(stream, options); }
    next() {
        const it = this.#it;
        if (it.waits !== null) return callLater(this, it, 'next');
        if (it.state === kDone) return Promise.resolve({ value: undefined, done: true });
        if (it.state === kNew) startIteration(it);
        return readNext(this, it);
    }
    return(value) {
        const it = this.#it;
        if (it.waits !== null) return callLater(this, it, 'return', value);
        if (it.state === kOpen) finishIteration(it);
        it.state = kDone;
        return Promise.resolve(value).then((v) => ({ value: v, done: true }));
    }
    throw(error) {
        const it = this.#it;
        if (it.waits !== null) return callLater(this, it, 'throw', error);
        if (it.state === kOpen) {
            error = it.error = aggregate(it.error, error);
            finishIteration(it);
        }
        it.state = kDone;
        return Promise.reject(error);
    }
}
// (Its class is what an async generator's is, by name and by prototype.)
Object.setPrototypeOf(StreamIterator.prototype, Object.getPrototypeOf(async function* () {}).prototype);
delete StreamIterator.prototype.constructor;

function callLater(iterator, it, method, value) {
    const { promise, resolve } = Promise.withResolvers();
    (it.calls ??= []).push([iterator, method, value, resolve]);
    return promise;
}
function startIteration(it) {
    it.state = kOpen;
    if (it.stream._startShort !== undefined && it.stream._startShort(it)) it.short = true;
    else joinIteration(it);
}
/// The iteration as a listener of the stream.
function joinIteration(it) {
    const stream = it.stream, state = stream._readableState;
    it.short = false;
    if (state && state.reader === null && stream._writableState === undefined && stream.setHeader === undefined) {
        state.reader = it;
        it.atEnd = state.endEmitted;
        stream.on('readable', readableHeard);
        stream.on('end', endHeard);
        stream.on('error', errorHeard);
        stream.on('close', closeHeard);
        if (state.closed || (!waitsForClose(state) && (state.errorEmitted || it.atEnd)) || (stream.req && stream.aborted)) tick(closedBefore, stream);
    } else {
        it.heard = () => wakeIteration(it);
        stream.on('readable', it.heard);
        it.cleanup = eos(stream, { writable: false }, (err) => iterationEnds(it, err));
    }
}
// The listeners of an iteration: what eos(stream, { writable: false }) would tell it of a stream that is a Readable and
// nothing more.
function waitsForClose(state) { return state.autoDestroy && state.emitClose && !state.closed; }
function readableHeard() { const it = this._readableState.reader; if (it !== null) wakeIteration(it); }
function endHeard() {
    const state = this._readableState, it = state.reader;
    if (it === null) return;
    it.atEnd = true;
    if (!waitsForClose(state) || state.destroyed) iterationEnds(it);
}
function errorHeard(err) { const it = this._readableState.reader; if (it !== null) iterationEnds(it, err); }
function closeHeard() {
    const state = this._readableState, it = state.reader;
    if (it === null) return;
    if (state.errored && typeof state.errored !== 'boolean') iterationEnds(it, state.errored);
    else if (!it.atEnd && !state.endEmitted) iterationEnds(it, ERR_STREAM_PREMATURE_CLOSE());
    else iterationEnds(it);
}
function closedBefore(stream) { closeHeard.call(stream); }

function iterationEnds(it, err) {
    if (it.told) return;
    it.told = true;
    it.error = err ? aggregate(it.error, err) : null;
    wakeIteration(it);
}
function wakeIteration(it) {
    if (it.waits === null || it.waits === kBusy || it.woken) return;
    it.woken = true;
    kResolved.then(() => {
        it.woken = false;
        if (it.waits !== null && it.waits !== kBusy && it.stream !== null) readNext(null, it);
    });
}
/// The next chunk: the promise of it, or for the next() that waits.
function readNext(iterator, it) {
    const stream = it.stream;
    try {
        const chunk = it.short ? stream._takeShort() : stream.destroyed ? null : stream.read();
        if (chunk !== null) {
            if (typeof chunk === 'object' && typeof chunk.then === 'function') return readPromise(it, chunk);
            return giveNext(it, { value: chunk, done: false });
        }
        if (it.error) throw it.error;
    } catch (e) {
        return failNext(it, e);
    }
    if (it.error === null) {
        finishIteration(it);
        return giveNext(it, { value: undefined, done: true });
    }
    return it.waits === null ? (it.waits = Promise.withResolvers()).promise : undefined;
}
/// A chunk that is a promise: what it gives is the value, as `yield` has it.
function readPromise(it, chunk) {
    const waits = it.waits === null ? Promise.withResolvers() : it.waits;
    it.waits = kBusy;
    chunk.then((value) => { it.waits = waits; giveNext(it, { value, done: false }); }, (e) => { it.waits = waits; failNext(it, e); });
    return waits.promise;
}
function giveNext(it, result) {
    const waits = it.waits;
    if (waits === null) return Promise.resolve(result);
    it.waits = null;
    waits.resolve(result);
    if (it.calls !== null) callsGoOn(it);
}
function failNext(it, e) {
    const error = it.error = aggregate(it.error, e), waits = it.waits;
    finishIteration(it);
    if (waits === null) return Promise.reject(error);
    it.waits = null;
    waits.reject(error);
    if (it.calls !== null) callsGoOn(it);
}
/// The calls that came while one waited, up to one that waits itself.
function callsGoOn(it) {
    const calls = it.calls;
    it.calls = null;
    while (calls.length > 0 && it.waits === null) {
        const [iterator, method, value, resolve] = calls.shift();
        resolve(iterator[method](value));
    }
    if (calls.length > 0) it.calls = calls;
}
function finishIteration(it) {
    const { stream, error, options } = it;
    it.state = kDone;
    it.stream = null;
    if (it.short) {
        // (At its end the request sees to the rest itself. Before that it becomes a stream like others, to be left.)
        if (error === null) return;
        stream._leaveShort();
        if (error === undefined && options && options.destroyOnReturn === false) return;
        stream.on('error', nop);
        abandon(stream);
        return;
    }
    const state = stream._readableState;
    if ((error || !options || options.destroyOnReturn !== false) && (error === undefined || state.autoDestroy)) {
        // (Its listeners stay, as Node's do: an error of the destroy is heard.)
        abandon(stream);
    } else if (it.cleanup !== null) {
        stream.off('readable', it.heard);
        it.cleanup();
    } else {
        stream.off('readable', readableHeard);
        stream.off('end', endHeard);
        stream.off('error', errorHeard);
        stream.off('close', closeHeard);
    }
    if (it.cleanup === null) state.reader = null;
}
const kBusy = {};
internal.streamIteration = { join: joinIteration, wake: wakeIteration, ends: iterationEnds, flowOn: emitReadable };

/// Destroys a stream its reader leaves: with an AbortError when it is not at its end.
function abandon(stream) {
    if (stream.destroyed) return;
    const r = stream._readableState, w = stream._writableState;
    const finished = (!r || r.endEmitted || (r.ended && r.length === 0)) && (!w || w.finished || (w.ended && w.length === 0));
    // (A request a server got: its connection stays, for the response.)
    if (stream._over !== undefined && !stream.req) stream.socket = null;
    stream.destroy(finished ? null : abortError());
}
function aggregate(a, b) { return a || b; }
function nop() {}

// Iterator helpers on streams (map, filter, toArray, forEach, reduce, some, every, find, take, drop).
Readable.prototype.map = function map(fn, options) {
    const src = this;
    return Readable.from((async function* () {
        for await (const chunk of src) yield await fn(chunk, options);
    })(), { objectMode: true });
};
Readable.prototype.filter = function filter(fn, options) {
    const src = this;
    return Readable.from((async function* () {
        for await (const chunk of src) if (await fn(chunk, options)) yield chunk;
    })(), { objectMode: true });
};
Readable.prototype.take = function take(n) {
    const src = this;
    return Readable.from((async function* () {
        if (n <= 0) return;
        for await (const chunk of src) { yield chunk; if (--n <= 0) return; }
    })(), { objectMode: true });
};
Readable.prototype.drop = function drop(n) {
    const src = this;
    return Readable.from((async function* () {
        for await (const chunk of src) { if (n > 0) { n--; continue; } yield chunk; }
    })(), { objectMode: true });
};
Readable.prototype.flatMap = function flatMap(fn, options) {
    const src = this;
    return Readable.from((async function* () {
        for await (const chunk of src) {
            const out = await fn(chunk, options);
            if (out !== null && typeof out === 'object' && (out[Symbol.iterator] || out[Symbol.asyncIterator])) yield* out;
            else yield out;
        }
    })(), { objectMode: true });
};
Readable.prototype.toArray = async function toArray() { const out = []; for await (const c of this) out.push(c); return out; };
Readable.prototype.forEach = async function forEach(fn) { for await (const c of this) await fn(c); };
Readable.prototype.reduce = async function reduce(fn, initial) {
    let acc = initial, first = arguments.length < 2;
    for await (const c of this) {
        if (first) { acc = c; first = false; } else acc = await fn(acc, c);
    }
    return acc;
};
Readable.prototype.some = async function some(fn) { for await (const c of this) if (await fn(c)) return true; return false; };
Readable.prototype.every = async function every(fn) { for await (const c of this) if (!(await fn(c))) return false; return true; };
Readable.prototype.find = async function find(fn) { for await (const c of this) if (await fn(c)) return c; return undefined; };

const readableProps = {
    readable: {
        get() { const r = this._readableState; return !!r && r.readable !== false && !r.destroyed && !r.errorEmitted && !r.endEmitted; },
        set(v) { if (this._readableState) this._readableState.readable = !!v; },
    },
    readableDidRead: { get() { return this._readableState.dataEmitted; } },
    readableAborted: { get() { const r = this._readableState; return !!(r.readable !== false && (r.destroyed || r.errored) && !r.endEmitted); } },
    readableHighWaterMark: { get() { return this._readableState.highWaterMark; } },
    readableBuffer: { get() { return this._readableState && this._readableState.buffer; } },
    readableFlowing: { get() { return this._readableState.flowing; }, set(v) { if (this._readableState) this._readableState.flowing = v; } },
    readableLength: { get() { return this._readableState.length; } },
    readableObjectMode: { get() { return this._readableState ? this._readableState.objectMode : false; } },
    readableEncoding: { get() { return this._readableState ? this._readableState.encoding : null; } },
    errored: { get() { return this._readableState ? this._readableState.errored : null; } },
    closed: { get() { return this._readableState ? this._readableState.closed : false; } },
    destroyed: {
        get() { return this._readableState ? this._readableState.destroyed : false; },
        set(v) { if (this._readableState) this._readableState.destroyed = v; },
    },
    readableEnded: { get() { return this._readableState ? this._readableState.endEmitted : false; } },
};
Object.defineProperties(Readable.prototype, readableProps);

Readable.from = function from(iterable, opts) {
    if (typeof iterable === 'string' || iterable instanceof Buffer) {
        return new Readable(Object.assign({ objectMode: true }, opts, { read() { this.push(iterable); this.push(null); } }));
    }
    let iterator;
    let isAsync;
    if (iterable && typeof iterable[Symbol.asyncIterator] === 'function') {
        isAsync = true;
        iterator = iterable[Symbol.asyncIterator]();
    } else if (iterable && typeof iterable[Symbol.iterator] === 'function') {
        isAsync = false;
        iterator = iterable[Symbol.iterator]();
    } else {
        throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('iterable', 'Iterable', iterable);
    }
    const readable = new Readable(Object.assign({ objectMode: true, highWaterMark: 1 }, opts));
    let reading = false;
    readable._read = function () {
        if (!reading) { reading = true; next(); }
    };
    readable._destroy = function (error, cb) {
        close(error).then(() => process.nextTick(cb, error), (e) => process.nextTick(cb, e || error));
    };
    async function close(error) {
        const hadError = error !== undefined && error !== null;
        const hasThrow = typeof iterator.throw === 'function';
        if (hadError && hasThrow) {
            const { value, done } = await iterator.throw(error);
            await value;
            if (done) return;
        }
        if (typeof iterator.return === 'function') {
            const { value } = await iterator.return();
            await value;
        }
    }
    async function next() {
        for (;;) {
            try {
                const { value, done } = isAsync ? await iterator.next() : iterator.next();
                if (done) {
                    readable.push(null);
                } else {
                    const res = value && typeof value.then === 'function' ? await value : value;
                    if (res === null) {
                        reading = false;
                        throw ERR_STREAM_NULL_VALUES();
                    } else if (readable.push(res)) {
                        continue;
                    } else {
                        reading = false;
                    }
                }
            } catch (err) {
                readable.destroy(err);
            }
            break;
        }
    }
    return readable;
};

// ---- Writable ----
const kBufferedValue = Symbol('kBufferedValue');  // the writes that wait, null when none does
const kOnFinished = Symbol('kOnFinished');        // the callbacks of `end`, null when there is none
const kWritableRare = { errored: null, defaultEncoding: 'utf8' };
class WritableState {
    constructor(options, stream, isDuplex) {
        let flags = sharedFlags(options) | kDecodeStrings | kAllBuffers | kAllNoop;
        if (options) {
            if (isDuplex && options.writableObjectMode) flags |= kObjectMode;
            if (options.decodeStrings === false) flags &= ~kDecodeStrings;
        }
        this.highWaterMark = getHighWaterMark(options, isDuplex ? 'writableHighWaterMark' : 'highWaterMark', (flags & kObjectMode) !== 0);
        this.length = 0;
        this.corked = 0;
        this.onwrite = onwriteOf(stream);
        this.writecb = null;
        this.writelen = 0;
        this.afterWriteTickInfo = null;
        this.bufferedIndex = 0;
        this.pendingcb = 0;
        this[kState] = flags;
        this[kBufferedValue] = null;
        this[kOnFinished] = null;
        this[kRare] = kWritableRare;
        if (options && options.defaultEncoding) this.defaultEncoding = options.defaultEncoding;
    }
    get buffered() { return this[kBufferedValue] === null ? [] : this[kBufferedValue]; }
    get objectMode() { return (this[kState] & kObjectMode) !== 0; }
    set objectMode(value) { this[kState] = value ? this[kState] | kObjectMode : this[kState] & ~kObjectMode; }
    get ended() { return (this[kState] & kEnded) !== 0; }
    set ended(value) { this[kState] = value ? this[kState] | kEnded : this[kState] & ~kEnded; }
    get constructed() { return (this[kState] & kConstructed) !== 0; }
    set constructed(value) { this[kState] = value ? this[kState] | kConstructed : this[kState] & ~kConstructed; }
    get sync() { return (this[kState] & kSync) !== 0; }
    set sync(value) { this[kState] = value ? this[kState] | kSync : this[kState] & ~kSync; }
    get errorEmitted() { return (this[kState] & kErrorEmitted) !== 0; }
    set errorEmitted(value) { this[kState] = value ? this[kState] | kErrorEmitted : this[kState] & ~kErrorEmitted; }
    get emitClose() { return (this[kState] & kEmitClose) !== 0; }
    set emitClose(value) { this[kState] = value ? this[kState] | kEmitClose : this[kState] & ~kEmitClose; }
    get autoDestroy() { return (this[kState] & kAutoDestroy) !== 0; }
    set autoDestroy(value) { this[kState] = value ? this[kState] | kAutoDestroy : this[kState] & ~kAutoDestroy; }
    get destroyed() { return (this[kState] & kIsDestroyed) !== 0; }
    set destroyed(value) { this[kState] = value ? this[kState] | kIsDestroyed : this[kState] & ~kIsDestroyed; }
    get closed() { return (this[kState] & kClosed) !== 0; }
    set closed(value) { this[kState] = value ? this[kState] | kClosed : this[kState] & ~kClosed; }
    get closeEmitted() { return (this[kState] & kCloseEmitted) !== 0; }
    set closeEmitted(value) { this[kState] = value ? this[kState] | kCloseEmitted : this[kState] & ~kCloseEmitted; }
    get finalCalled() { return (this[kState] & kFinalCalled) !== 0; }
    set finalCalled(value) { this[kState] = value ? this[kState] | kFinalCalled : this[kState] & ~kFinalCalled; }
    get needDrain() { return (this[kState] & kNeedDrain) !== 0; }
    set needDrain(value) { this[kState] = value ? this[kState] | kNeedDrain : this[kState] & ~kNeedDrain; }
    get ending() { return (this[kState] & kWriteEnding) !== 0; }
    set ending(value) { this[kState] = value ? this[kState] | kWriteEnding : this[kState] & ~kWriteEnding; }
    get finished() { return (this[kState] & kFinished) !== 0; }
    set finished(value) { this[kState] = value ? this[kState] | kFinished : this[kState] & ~kFinished; }
    get decodeStrings() { return (this[kState] & kDecodeStrings) !== 0; }
    set decodeStrings(value) { this[kState] = value ? this[kState] | kDecodeStrings : this[kState] & ~kDecodeStrings; }
    get writing() { return (this[kState] & kWriting) !== 0; }
    set writing(value) { this[kState] = value ? this[kState] | kWriting : this[kState] & ~kWriting; }
    get bufferProcessing() { return (this[kState] & kBufferProcessing) !== 0; }
    set bufferProcessing(value) { this[kState] = value ? this[kState] | kBufferProcessing : this[kState] & ~kBufferProcessing; }
    get prefinished() { return (this[kState] & kPrefinished) !== 0; }
    set prefinished(value) { this[kState] = value ? this[kState] | kPrefinished : this[kState] & ~kPrefinished; }
    get allBuffers() { return (this[kState] & kAllBuffers) !== 0; }
    set allBuffers(value) { this[kState] = value ? this[kState] | kAllBuffers : this[kState] & ~kAllBuffers; }
    get allNoop() { return (this[kState] & kAllNoop) !== 0; }
    set allNoop(value) { this[kState] = value ? this[kState] | kAllNoop : this[kState] & ~kAllNoop; }
    get errored() { return this[kRare].errored; }
    set errored(value) {
        this[kState] = value ? this[kState] | kErrored : this[kState] & ~kErrored;
        if (value !== this[kRare].errored) rareOf(this, kWritableRare).errored = value;
    }
    get defaultEncoding() { return this[kRare].defaultEncoding; }
    set defaultEncoding(value) { if (value !== this[kRare].defaultEncoding) rareOf(this, kWritableRare).defaultEncoding = value; }
}
const onwriteOf = (stream) => (er) => onwrite(stream, er);

function Writable(options) {
    if (options === internal.lazyStream) { EE.call(this); return; }
    const isDuplex = this instanceof Duplex;
    if (new.target === undefined && !isDuplex && !(this instanceof Writable)) return new Writable(options);
    this._writableState = new WritableState(options, this, isDuplex);
    if (options) {
        if (typeof options.write === 'function') this._write = options.write;
        if (typeof options.writev === 'function') this._writev = options.writev;
        if (typeof options.destroy === 'function') this._destroy = options.destroy;
        if (typeof options.final === 'function') this._final = options.final;
        if (typeof options.construct === 'function') this._construct = options.construct;
        if (options.signal) addAbortSignal(options.signal, this);
    }
    Stream.call(this, options);
    if (!isDuplex && typeof this._construct === 'function') constructStream(this);
}
Object.setPrototypeOf(Writable.prototype, Stream.prototype);
Object.setPrototypeOf(Writable, Stream);
Object.defineProperty(Writable, Symbol.hasInstance, {
    value(object) {
        // OrdinaryHasInstance (the engine has no Function.prototype[Symbol.hasInstance]).
        if (object !== null && (typeof object === 'object' || typeof object === 'function') && Object.prototype.isPrototypeOf.call(this.prototype, object)) return true;
        if (this !== Writable) return false;
        return !!(object && object._writableState instanceof WritableState);
    },
});

Writable.prototype.pipe = function () { errorOrDestroy(this, errorCode(Error, 'ERR_STREAM_CANNOT_PIPE', 'Cannot pipe, not readable')); };

function _write(stream, chunk, encoding, cb) {
    const state = stream._writableState;
    if (typeof encoding === 'function') { cb = encoding; encoding = state.defaultEncoding; }
    else {
        if (!encoding) encoding = state.defaultEncoding;
        else if (encoding !== 'buffer' && !Buffer.isEncoding(encoding)) throw require('internal/errors').codes.ERR_UNKNOWN_ENCODING(encoding);
        if (typeof cb !== 'function') cb = nop;
    }
    if (chunk === null) throw ERR_STREAM_NULL_VALUES();
    if ((state[kState] & kObjectMode) === 0) {
        if (typeof chunk === 'string') {
            if ((state[kState] & kDecodeStrings) !== 0) { chunk = Buffer.from(chunk, encoding); encoding = 'buffer'; }
        } else if (chunk instanceof Buffer) encoding = 'buffer';
        else if (chunk instanceof Uint8Array) { chunk = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength); encoding = 'buffer'; }
        else throw ERR_INVALID_CHUNK(chunk);
    }
    if ((state[kState] & (kWriteEnding | kIsDestroyed)) !== 0) {
        const err = state.ending ? ERR_STREAM_WRITE_AFTER_END() : ERR_STREAM_DESTROYED('write');
        process.nextTick(cb, err);
        errorOrDestroy(stream, err);
        return err;
    }
    state.pendingcb++;
    return writeOrBuffer(stream, state, chunk, encoding, cb);
}
Writable.prototype.write = function write(chunk, encoding, cb) {
    return _write(this, chunk, encoding, cb) === true;
};
Writable.prototype.cork = function cork() { this._writableState.corked++; };
Writable.prototype.uncork = function uncork() {
    const state = this._writableState;
    if (state.corked) {
        state.corked--;
        if (!state.writing) clearBuffer(this, state);
    }
};
Writable.prototype.setDefaultEncoding = function setDefaultEncoding(encoding) {
    if (typeof encoding === 'string') encoding = encoding.toLowerCase();
    if (!Buffer.isEncoding(encoding)) throw require('internal/errors').codes.ERR_UNKNOWN_ENCODING(encoding);
    this._writableState.defaultEncoding = encoding;
    return this;
};

function writeOrBuffer(stream, state, chunk, encoding, callback) {
    const len = (state[kState] & kObjectMode) !== 0 ? 1 : chunk.length;
    state.length += len;
    const ret = state.length < state.highWaterMark;
    if (!ret) state[kState] |= kNeedDrain;
    if ((state[kState] & (kWriting | kErrored | kConstructed)) !== kConstructed || state.corked) {
        if (state[kBufferedValue] === null) state[kBufferedValue] = [];
        state[kBufferedValue].push({ chunk, encoding, callback });
        if (encoding !== 'buffer') state[kState] &= ~kAllBuffers;
        if (callback !== nop) state[kState] &= ~kAllNoop;
    } else {
        state.writelen = len;
        state.writecb = callback;
        state[kState] |= kWriting | kSync;
        stream._write(chunk, encoding, state.onwrite);
        state[kState] &= ~kSync;
    }
    return ret && (state[kState] & (kErrored | kIsDestroyed)) === 0;
}

function doWrite(stream, state, writev, len, chunk, encoding, cb) {
    state.writelen = len;
    state.writecb = cb;
    state[kState] |= kWriting | kSync;
    if ((state[kState] & kIsDestroyed) !== 0) state.onwrite(ERR_STREAM_DESTROYED('write'));
    else if (writev) stream._writev(chunk, state.onwrite);
    else stream._write(chunk, encoding, state.onwrite);
    state[kState] &= ~kSync;
}

function onwriteError(stream, state, er, cb) {
    --state.pendingcb;
    cb(er);
    errorBuffer(state);
    errorOrDestroy(stream, er);
}

function onwrite(stream, er) {
    const state = stream._writableState;
    const sync = (state[kState] & kSync) !== 0;
    const cb = state.writecb;
    if (typeof cb !== 'function') {
        errorOrDestroy(stream, ERR_MULTIPLE_CALLBACK());
        return;
    }
    state[kState] &= ~kWriting;
    state.writecb = null;
    state.length -= state.writelen;
    state.writelen = 0;
    if (er) {
        if (!state.errored) state.errored = er;
        if (stream._readableState && !stream._readableState.errored) stream._readableState.errored = er;
        if (sync) process.nextTick(onwriteError, stream, state, er, cb);
        else onwriteError(stream, state, er, cb);
    } else {
        if (state[kBufferedValue] !== null) clearBuffer(stream, state);
        if (sync) {
            if (state.afterWriteTickInfo !== null && state.afterWriteTickInfo.cb === cb) {
                state.afterWriteTickInfo.count++;
            } else {
                state.afterWriteTickInfo = { count: 1, cb, stream, state };
                process.nextTick(afterWriteTick, state.afterWriteTickInfo);
            }
        } else {
            afterWrite(stream, state, 1, cb);
        }
    }
}
function afterWriteTick({ stream, state, count, cb }) {
    state.afterWriteTickInfo = null;
    return afterWrite(stream, state, count, cb);
}
function afterWrite(stream, state, count, cb) {
    if ((state[kState] & (kWriteEnding | kNeedDrain)) === kNeedDrain && state.length === 0 && !stream.destroyed) {
        state[kState] &= ~kNeedDrain;
        stream.emit('drain');
    }
    while (count-- > 0) {
        state.pendingcb--;
        cb();
    }
    if ((state[kState] & kIsDestroyed) !== 0) errorBuffer(state);
    finishMaybe(stream, state);
}
function callOnFinished(state, error) {
    const callbacks = state[kOnFinished];
    state[kOnFinished] = null;
    for (const cb of callbacks) cb(error());
}
function errorBuffer(state) {
    if (state.writing) return;
    const buffered = state.buffered;
    for (let n = state.bufferedIndex; n < buffered.length; ++n) {
        const { chunk, callback } = buffered[n];
        const len = state.objectMode ? 1 : chunk.length;
        state.length -= len;
        callback(state.errored || ERR_STREAM_DESTROYED('write'));
    }
    if (state[kOnFinished] !== null) callOnFinished(state, () => state.errored || ERR_STREAM_DESTROYED('end'));
    state[kBufferedValue] = null;
    state.bufferedIndex = 0;
    state.allBuffers = true;
    state.allNoop = true;
}
function clearBuffer(stream, state) {
    if (state.corked || (state[kState] & (kBufferProcessing | kIsDestroyed | kConstructed)) !== kConstructed) return;
    const { bufferedIndex, objectMode } = state, buffered = state[kBufferedValue];
    if (buffered === null) return;
    const bufferedLength = buffered.length - bufferedIndex;
    let i = bufferedIndex;
    state.bufferProcessing = true;
    if (bufferedLength > 1 && stream._writev) {
        state.pendingcb -= bufferedLength - 1;
        const callback = state.allNoop ? nop : (err) => {
            for (let n = i; n < buffered.length; ++n) buffered[n].callback(err);
        };
        const chunks = state.allNoop && i === 0 ? buffered : buffered.slice(i);
        chunks.allBuffers = state.allBuffers;
        doWrite(stream, state, true, state.length, chunks, '', callback);
        state[kBufferedValue] = null;
        state.bufferedIndex = 0;
        state.allBuffers = true;
        state.allNoop = true;
    } else {
        do {
            const { chunk, encoding, callback } = buffered[i];
            buffered[i++] = null;
            const len = objectMode ? 1 : chunk.length;
            doWrite(stream, state, false, len, chunk, encoding, callback);
        } while (i < buffered.length && (state[kState] & kWriting) === 0);
        if (i === buffered.length) {
            state[kBufferedValue] = null;
            state.bufferedIndex = 0;
        } else if (i > 256) {
            buffered.splice(0, i);
            state.bufferedIndex = 0;
        } else {
            state.bufferedIndex = i;
        }
    }
    state.bufferProcessing = false;
}

Writable.prototype._write = function _write_(chunk, encoding, cb) {
    if (this._writev) this._writev([{ chunk, encoding }], cb);
    else throw ERR_METHOD_NOT_IMPLEMENTED('_write()');
};
Writable.prototype._writev = null;

Writable.prototype.end = function end(chunk, encoding, cb) {
    const state = this._writableState;
    if (typeof chunk === 'function') { cb = chunk; chunk = null; encoding = null; }
    else if (typeof encoding === 'function') { cb = encoding; encoding = null; }
    let err;
    if (chunk !== null && chunk !== undefined) {
        const ret = _write(this, chunk, encoding);
        if (ret instanceof Error) err = ret;
    }
    if (state.corked) {
        state.corked = 1;
        this.uncork();
    }
    if (err) {
        // already errored
    } else if (!state.errored && !state.ending) {
        state.ending = true;
        finishMaybe(this, state, true);
        state.ended = true;
    } else if (state.finished) {
        err = errorCode(Error, 'ERR_STREAM_ALREADY_FINISHED', 'Cannot call end after a stream was finished');
    } else if (state.destroyed) {
        err = ERR_STREAM_DESTROYED('end');
    }
    if (typeof cb === 'function') {
        if (err || state.finished) process.nextTick(cb, err);
        else if (state[kOnFinished] === null) state[kOnFinished] = [cb];
        else state[kOnFinished].push(cb);
    }
    return this;
};

function needFinish(state) {
    return (state[kState] & (kWriteEnding | kIsDestroyed | kConstructed | kErrored | kFinished | kWriting | kErrorEmitted | kCloseEmitted)) ===
        (kWriteEnding | kConstructed) && state.length === 0 && state[kBufferedValue] === null;
}
function callFinal(stream, state) {
    let called = false;
    function onFinish(err) {
        if (called) { errorOrDestroy(stream, ERR_MULTIPLE_CALLBACK()); return; }
        called = true;
        state.pendingcb--;
        if (err) {
            if (state[kOnFinished] !== null) callOnFinished(state, () => err);
            errorOrDestroy(stream, err);
        } else if (needFinish(state)) {
            state.prefinished = true;
            stream.emit('prefinish');
            state.pendingcb++;
            process.nextTick(finish, stream, state);
        }
    }
    state.sync = true;
    state.pendingcb++;
    try { stream._final(onFinish); } catch (err) { onFinish(err); }
    state.sync = false;
}
function prefinish(stream, state) {
    if (!state.prefinished && !state.finalCalled) {
        if (typeof stream._final === 'function' && !state.destroyed) {
            state.finalCalled = true;
            callFinal(stream, state);
        } else {
            state.prefinished = true;
            stream.emit('prefinish');
        }
    }
}
function finishMaybe(stream, state, sync) {
    if (needFinish(state)) {
        prefinish(stream, state);
        if (state.pendingcb === 0) {
            if (sync) {
                state.pendingcb++;
                process.nextTick((s, st) => { if (needFinish(st)) finish(s, st); else st.pendingcb--; }, stream, state);
            } else if (needFinish(state)) {
                state.pendingcb++;
                finish(stream, state);
            }
        }
    }
}
function finish(stream, state) {
    state.pendingcb--;
    state.finished = true;
    if (state[kOnFinished] !== null) callOnFinished(state, nop);
    stream.emit('finish');
    if (state.autoDestroy) {
        const rState = stream._readableState;
        const autoDestroy = !rState || (rState.autoDestroy && (rState.endEmitted || rState.readable === false));
        if (autoDestroy) stream.destroy();
    }
}

Writable.prototype.destroy = function destroy(err, cb) {
    const state = this._writableState;
    if (!state.destroyed && (state[kBufferedValue] !== null || state[kOnFinished] !== null)) process.nextTick(errorBuffer, state);
    return destroyImpl(this, err, cb);
};
Writable.prototype._destroy = function _destroy(err, cb) { cb(err); };
Writable.prototype._undestroy = function _undestroy() {
    const w = this._writableState;
    w.destroyed = false; w.closed = false; w.closeEmitted = false; w.errored = null; w.errorEmitted = false;
    w.ended = false; w.ending = false; w.finalCalled = false; w.prefinished = false; w.finished = false;
};
Writable.prototype[EE.captureRejectionSymbol] = function (err) { this.destroy(err); };

const writableProps = {
    closed: { get() { return this._writableState ? this._writableState.closed : false; } },
    destroyed: {
        get() { return this._writableState ? this._writableState.destroyed : false; },
        set(v) { if (this._writableState) this._writableState.destroyed = v; },
    },
    writable: {
        get() {
            const w = this._writableState;
            return !!w && w.writable !== false && !w.destroyed && !w.errored && !w.ending && !w.ended;
        },
        set(v) { if (this._writableState) this._writableState.writable = !!v; },
    },
    writableFinished: { get() { return this._writableState ? this._writableState.finished : false; } },
    writableObjectMode: { get() { return this._writableState ? this._writableState.objectMode : false; } },
    writableBuffer: { get() { return this._writableState && this._writableState.buffered.slice(this._writableState.bufferedIndex); } },
    writableEnded: { get() { return this._writableState ? this._writableState.ending : false; } },
    writableNeedDrain: { get() { const w = this._writableState; return w ? !w.destroyed && !w.ending && w.needDrain : false; } },
    writableHighWaterMark: { get() { return this._writableState && this._writableState.highWaterMark; } },
    writableCorked: { get() { return this._writableState ? this._writableState.corked : 0; } },
    writableLength: { get() { return this._writableState && this._writableState.length; } },
    errored: { get() { return this._writableState ? this._writableState.errored : null; } },
    writableAborted: { get() { const w = this._writableState; return !!(w.writable !== false && (w.destroyed || w.errored) && !w.finished); } },
};
Object.defineProperties(Writable.prototype, writableProps);

// ---- Duplex ----
function Duplex(options) {
    if (new.target === undefined && !(this instanceof Duplex)) return new Duplex(options);
    Readable.call(this, options);
    this._writableState = new WritableState(options, this, true);
    if (options) {
        this.allowHalfOpen = options.allowHalfOpen !== false;
        if (options.readable === false) {
            this._readableState.readable = false;
            this._readableState.ended = true;
            this._readableState.endEmitted = true;
        }
        if (options.writable === false) {
            this._writableState.writable = false;
            this._writableState.ending = true;
            this._writableState.ended = true;
            this._writableState.finished = true;
        }
        if (typeof options.write === 'function') this._write = options.write;
        if (typeof options.writev === 'function') this._writev = options.writev;
        if (typeof options.final === 'function') this._final = options.final;
        if (options.signal) addAbortSignal(options.signal, this);
    } else {
        this.allowHalfOpen = true;
    }
    // Readable.call did not start a construct for a Duplex: it needs both states.
    if (typeof this._construct === 'function') constructStream(this);
}
Object.setPrototypeOf(Duplex.prototype, Readable.prototype);
Object.setPrototypeOf(Duplex, Readable);
for (const method of Object.keys(Writable.prototype)) {
    if (!Duplex.prototype[method]) Duplex.prototype[method] = Writable.prototype[method];
}
for (const m of ['write', 'end', 'cork', 'uncork', 'setDefaultEncoding', '_write']) Duplex.prototype[m] = Writable.prototype[m];
Duplex.prototype._writev = null;
const duplexWritable = {};
for (const k of Object.keys(writableProps)) if (k !== 'destroyed' && k !== 'errored' && k !== 'closed') duplexWritable[k] = writableProps[k];
Object.defineProperties(Duplex.prototype, duplexWritable);
Object.defineProperties(Duplex.prototype, {
    destroyed: {
        get() { return this._readableState.destroyed && this._writableState.destroyed; },
        set(v) { this._readableState.destroyed = v; this._writableState.destroyed = v; },
    },
});
Duplex.prototype.destroy = function destroy(err, cb) {
    const w = this._writableState;
    if (!w.destroyed && (w[kBufferedValue] !== null || w[kOnFinished] !== null)) process.nextTick(errorBuffer, w);
    return destroyImpl(this, err, cb);
};
Duplex.from = function from(body) {
    if (body instanceof Duplex) return body;
    if (body && (body[Symbol.asyncIterator] || body[Symbol.iterator])) return Readable.from(body);
    throw require('internal/errors').notImplemented('Duplex.from of this value');
};

// ---- Transform and PassThrough ----
const kCallback = Symbol('kCallback');
function Transform(options) {
    if (new.target === undefined && !(this instanceof Transform)) return new Transform(options);
    const readableHighWaterMark = options ? getHighWaterMark(options, 'readableHighWaterMark', options.readableObjectMode || options.objectMode) : null;
    if (readableHighWaterMark === 0) {
        options = Object.assign({}, options, { highWaterMark: null, readableHighWaterMark, writableHighWaterMark: options.writableHighWaterMark || 0 });
    }
    Duplex.call(this, options);
    this._readableState.sync = false;
    this[kCallback] = null;
    if (options) {
        if (typeof options.transform === 'function') this._transform = options.transform;
        if (typeof options.flush === 'function') this._flush = options.flush;
    }
    this.on('prefinish', prefinishTransform);
}
Object.setPrototypeOf(Transform.prototype, Duplex.prototype);
Object.setPrototypeOf(Transform, Duplex);
function finalTransform(cb) {
    if (typeof this._flush === 'function' && !this.destroyed) {
        this._flush((er, data) => {
            if (er) {
                if (cb) cb(er);
                else this.destroy(er);
                return;
            }
            if (data != null) this.push(data);
            this.push(null);
            if (cb) cb();
        });
    } else {
        this.push(null);
        if (cb) cb();
    }
}
function prefinishTransform() {
    if (this._final !== finalTransform) finalTransform.call(this);
}
Transform.prototype._final = finalTransform;
Transform.prototype._transform = function () { throw ERR_METHOD_NOT_IMPLEMENTED('_transform()'); };
Transform.prototype._write = function (chunk, encoding, callback) {
    const rState = this._readableState;
    const wState = this._writableState;
    const length = rState.length;
    this._transform(chunk, encoding, (err, val) => {
        if (err) { callback(err); return; }
        if (val != null) this.push(val);
        if (wState.ended || length === rState.length || rState.length < rState.highWaterMark) callback();
        else this[kCallback] = callback;
    });
};
Transform.prototype._read = function () {
    if (this[kCallback]) {
        const callback = this[kCallback];
        this[kCallback] = null;
        callback();
    }
};

function PassThrough(options) {
    if (new.target === undefined && !(this instanceof PassThrough)) return new PassThrough(options);
    Transform.call(this, options);
}
Object.setPrototypeOf(PassThrough.prototype, Transform.prototype);
Object.setPrototypeOf(PassThrough, Transform);
PassThrough.prototype._transform = function (chunk, encoding, cb) { cb(null, chunk); };

// ---- finished (end-of-stream) ----
function isReadableNodeStream(s) { return !!(s && typeof s.pipe === 'function' && typeof s.on === 'function' && (!s._writableState || (s._readableState && s._readableState.readable !== false))); }
function isWritableNodeStream(s) { return !!(s && typeof s.write === 'function' && typeof s.on === 'function' && (!s._readableState || (s._writableState && s._writableState.writable !== false))); }

function eos(stream, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    options = options || {};
    let called = false;
    const cb = (err) => {
        if (called) return;
        called = true;
        callback.call(stream, err);
    };
    const readable = options.readable !== undefined ? options.readable : isReadableNodeStream(stream);
    const writable = options.writable !== undefined ? options.writable : isWritableNodeStream(stream);
    const wState = stream._writableState;
    const rState = stream._readableState;
    let writableFinished = !!(wState && wState.finished);
    let readableFinished = !!(rState && rState.endEmitted);
    const onfinish = () => {
        writableFinished = true;
        if (stream.destroyed) willEmitClose = false;
        if (willEmitClose && (!stream.readable || readable)) return;
        if (!readable || readableFinished) cb();
    };
    const onend = () => {
        readableFinished = true;
        if (stream.destroyed) willEmitClose = false;
        if (willEmitClose && (!stream.writable || writable)) return;
        if (!writable || writableFinished) cb();
    };
    const onerror = (err) => cb(err);
    let willEmitClose = (wState && wState.autoDestroy && wState.emitClose && wState.closed === false) ||
        (rState && rState.autoDestroy && rState.emitClose && rState.closed === false);
    let closed = (wState && wState.closed) || (rState && rState.closed);
    const onclose = () => {
        closed = true;
        const errored = (wState && wState.errored) || (rState && rState.errored);
        if (errored && typeof errored !== 'boolean') return cb(errored);
        if (readable && !readableFinished && isReadableNodeStream(stream)) {
            if (!(rState && rState.endEmitted)) return cb(ERR_STREAM_PREMATURE_CLOSE());
        }
        if (writable && !writableFinished) {
            if (!(wState && wState.finished)) return cb(ERR_STREAM_PREMATURE_CLOSE());
        }
        cb();
    };
    const onrequest = () => stream.on('finish', onfinish);
    if (stream.setHeader && typeof stream.abort === 'function') {
        stream.on('complete', onfinish);
        if (!willEmitClose) stream.on('abort', onclose);
        if (stream.req) onrequest();
        else stream.on('request', onrequest);
    }
    stream.on('end', onend);
    stream.on('finish', onfinish);
    if (options.error !== false) stream.on('error', onerror);
    stream.on('close', onclose);
    if (closed) process.nextTick(onclose);
    else if ((wState && wState.errorEmitted) || (rState && rState.errorEmitted)) {
        if (!willEmitClose) process.nextTick(onclose);
    } else if (!readable && (!willEmitClose || stream.readable) && writableFinished) {
        process.nextTick(onclose);
    } else if (!writable && (!willEmitClose || stream.writable) && readableFinished) {
        process.nextTick(onclose);
    } else if (rState && stream.req && stream.aborted) {
        process.nextTick(onclose);
    }
    const cleanup = () => {
        callback = nop;
        stream.removeListener('aborted', onclose);
        stream.removeListener('complete', onfinish);
        stream.removeListener('abort', onclose);
        stream.removeListener('request', onrequest);
        if (stream.req) stream.req.removeListener('finish', onfinish);
        stream.removeListener('end', onend);
        stream.removeListener('finish', onfinish);
        stream.removeListener('error', onerror);
        stream.removeListener('close', onclose);
    };
    if (options.signal && !closed) {
        const abort = () => {
            const endCallback = callback;
            cleanup();
            endCallback.call(stream, abortError(options.signal.reason));
        };
        if (options.signal.aborted) process.nextTick(abort);
        else {
            const originalCallback = callback;
            options.signal.addEventListener('abort', abort, { once: true });
            callback = function (...args) {
                options.signal.removeEventListener('abort', abort);
                originalCallback.apply(stream, args);
            };
        }
    }
    return cleanup;
}
function finished(stream, opts, cb) { return eos(stream, opts, cb); }

function destroyer(stream, err) {
    if (!stream || stream.destroyed) return;
    if (typeof stream.destroy === 'function') stream.destroy(err);
    else if (typeof stream.close === 'function') stream.close();
}

// ---- pipeline ----
function pipeline(...streams) {
    let callback = typeof streams[streams.length - 1] === 'function' ? streams.pop() : null;
    if (Array.isArray(streams[0]) && streams.length === 1) streams = streams[0];
    if (!callback) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    return pipelineImpl(streams, callback);
}

function pipelineImpl(streams, callback, opts) {
    let error;
    let finishCount = 0;
    const destroys = [];
    let lastResult;
    const finishImpl = (err, final) => {
        if (err && (!error || error.code === 'ERR_STREAM_PREMATURE_CLOSE')) error = err;
        if (!error && !final) return;
        while (destroys.length) destroys.shift()(error);
        if (final) {
            const cb = callback;
            callback = null;
            if (cb) process.nextTick(cb, error, lastResult);
        }
    };
    const finish = (err) => finishImpl(err, --finishCount === 0);
    let ret;
    for (let i = 0; i < streams.length; i++) {
        const stream = streams[i];
        const reading = i < streams.length - 1;
        const writing = i > 0;
        const end = reading || !opts || opts.end !== false;
        const isLast = i === streams.length - 1;
        if (stream && typeof stream.on === 'function' && (typeof stream.pipe === 'function' || typeof stream.write === 'function')) {
            if (end) {
                finishCount++;
                const cleanup = eos(stream, { readable: reading, writable: writing }, (err) => {
                    if (err && err.code === 'ERR_STREAM_PREMATURE_CLOSE' && reading && stream._readableState && stream._readableState.ended) err = undefined;
                    finish(err);
                });
                destroys.push((err) => { cleanup(); if (err) destroyer(stream, err); });
                if (!reading) {
                    stream.on('error', nop);
                }
            }
        }
        if (i === 0) {
            if (typeof stream === 'function') {
                ret = stream({ signal: undefined });
            } else if (stream && (typeof stream[Symbol.asyncIterator] === 'function' || typeof stream[Symbol.iterator] === 'function') && typeof stream.pipe !== 'function') {
                ret = Readable.from(stream);
                finishCount++;
                destroys.push(eos(ret, { writable: false }, finish));
            } else {
                ret = stream;
            }
        } else if (typeof stream === 'function') {
            const src = ret;
            const iterable = typeof src[Symbol.asyncIterator] === 'function' ? src : Readable.from(src);
            ret = stream(iterable, { signal: undefined });
            if (isLast) {
                finishCount++;
                Promise.resolve(ret).then((v) => { lastResult = v; finish(); }, (e) => finish(e));
            } else if (ret && typeof ret[Symbol.asyncIterator] === 'function') {
                ret = Readable.from(ret);
                finishCount++;
                destroys.push(eos(ret, { writable: false }, finish));
            }
        } else {
            ret.pipe(stream, { end });
            ret.on('error', (err) => finish(err));
            ret = stream;
        }
    }
    return ret;
}

function addAbortSignal(signal, stream) {
    const onAbort = () => stream.destroy(abortError(signal.reason));
    if (signal.aborted) onAbort();
    else {
        signal.addEventListener('abort', onAbort, { once: true });
        eos(stream, () => signal.removeEventListener('abort', onAbort));
    }
    return stream;
}

const promises = {
    pipeline(...streams) {
        return new Promise((resolve, reject) => {
            let opts;
            const last = streams[streams.length - 1];
            if (last && typeof last === 'object' && !last.pipe && !last.write && !last[Symbol.asyncIterator] && !last[Symbol.iterator]) opts = streams.pop();
            if (Array.isArray(streams[0]) && streams.length === 1) streams = streams[0];
            pipelineImpl(streams, (err, value) => (err ? reject(err) : resolve(value)), opts);
        });
    },
    finished(stream, opts) {
        return new Promise((resolve, reject) => eos(stream, opts, (err) => (err ? reject(err) : resolve())));
    },
};

function isReadable(s) { return !!(s && s.readable && !s.destroyed); }
function isErrored(s) { return !!(s && (s.errored || (s._readableState && s._readableState.errored) || (s._writableState && s._writableState.errored))); }
function isDisturbed(s) { return !!(s && (s.readableDidRead || s.readableAborted)); }

Stream.Stream = Stream;
Stream.Readable = Readable;
Stream.Writable = Writable;
Stream.Duplex = Duplex;
Stream.Transform = Transform;
Stream.PassThrough = PassThrough;
Stream.pipeline = pipeline;
Stream.finished = finished;
Stream.addAbortSignal = addAbortSignal;
Stream.destroy = destroyer;
Stream.isReadable = isReadable;
Stream.isErrored = isErrored;
Stream.isDisturbed = isDisturbed;
Stream.promises = promises;
Stream.getDefaultHighWaterMark = (objectMode) => (objectMode ? defaultObjectHwm : defaultHwm);
Stream.setDefaultHighWaterMark = (objectMode, value) => {
    if (!Number.isInteger(value) || value < 0) throw require('internal/errors').codes.ERR_OUT_OF_RANGE('value', '>= 0 && <= 9007199254740991', value);
    if (objectMode) defaultObjectHwm = value;
    else defaultHwm = value;
};
Stream.eos = finished;
Stream.isDestroyed = (s) => (s && (s._readableState || s._writableState) ? Boolean(s.destroyed) : null);
Stream.isWritable = (s) => (s && s._writableState ? Boolean(s.writable && !s.destroyed && !s.writableEnded) : null);
Stream._isArrayBufferView = (v) => ArrayBuffer.isView(v);
Readable.ReadableState = ReadableState;
Writable.WritableState = WritableState;
// compose, duplexPair and the conversions to and from web streams are in internal/stream_extra.js.
Stream.compose = (...streams) => require('internal/stream_extra').compose(...streams);
Stream.duplexPair = (options) => require('internal/stream_extra').duplexPair(options);
Readable.prototype.compose = function compose(stream, options) { return require('internal/stream_extra').compose(this, stream); };
Readable.fromWeb = (readableStream, options) => require('internal/stream_extra').readableFromWeb(readableStream, options);
Readable.toWeb = (readable, options) => require('internal/stream_extra').readableToWeb(readable);
Readable.wrap = (stream, options) => new Readable(options).wrap(stream);
Writable.fromWeb = (writableStream, options) => require('internal/stream_extra').writableFromWeb(writableStream, options);
Writable.toWeb = (writable) => require('internal/stream_extra').writableToWeb(writable);
Duplex.fromWeb = (pair, options) => require('internal/stream_extra').duplexFromWeb(pair, options);
Duplex.toWeb = (duplex) => require('internal/stream_extra').duplexToWeb(duplex);
Stream._isUint8Array = (v) => v instanceof Uint8Array;
Stream._uint8ArrayToBuffer = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
Object.defineProperty(pipeline, require('node/util').promisify.custom, { value: promises.pipeline });
Object.defineProperty(finished, require('node/util').promisify.custom, { value: promises.finished });

module.exports = Stream;
void kDestroyed; void toBuffer; void isChunk;
