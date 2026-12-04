// The parts of node:stream a program seldom uses: node/stream.js loads this file at the first use of one of them.
'use strict';
const Stream = require('node/stream');
const { Readable, Writable, Duplex, PassThrough } = Stream;

/// One Duplex out of two streams: what is written goes to `w`, what is read comes from `r`.
function duplexify(w, r) {
    const d = new Duplex({
        writableObjectMode: w.writableObjectMode, readableObjectMode: r.readableObjectMode,
        write(chunk, encoding, cb) {
            if (w.write(chunk, encoding)) cb();
            else w.once('drain', cb);
        },
        final(cb) { w.end(); cb(); },
        read() { r.resume(); },
        destroy(err, cb) { w.destroy(err); r.destroy(err); cb(err); },
    });
    r.on('data', (chunk) => { if (!d.push(chunk)) r.pause(); });
    r.on('end', () => d.push(null));
    r.on('error', (e) => d.destroy(e));
    w.on('error', (e) => d.destroy(e));
    r.pause();
    return d;
}

/// A function over an async iterable as a stream: what is written is what it reads, what it yields is what is read.
function fromFunction(fn) {
    const input = new PassThrough({ objectMode: true });
    return duplexify(input, Readable.from(fn(input)));
}

/// stream.compose: the streams as one Duplex, each piped to the next.
function compose(...streams) {
    if (streams.length === 0) throw require('internal/errors').codes.ERR_MISSING_ARGS?.('streams') || new TypeError('The "streams" argument must be specified');
    const parts = streams.map((s) => (typeof s === 'function' ? fromFunction(s) : s));
    for (let i = 0; i + 1 < parts.length; i++) {
        parts[i].pipe(parts[i + 1]);
        parts[i].on('error', (e) => parts[parts.length - 1].destroy(e));
    }
    return duplexify(parts[0], parts[parts.length - 1]);
}

const kCallback = Symbol('callback'), kOther = Symbol('other');
class DuplexSide extends Duplex {
    constructor(options) {
        super(options);
        this[kCallback] = null;
        this[kOther] = null;
    }
    _read() {
        const callback = this[kCallback];
        if (callback) { this[kCallback] = null; callback(); }
    }
    _write(chunk, encoding, callback) {
        if (chunk.length === 0) return void process.nextTick(callback);
        this[kOther].push(chunk);
        this[kOther][kCallback] = callback;
    }
    _final(callback) {
        this[kOther].on('end', callback);
        this[kOther].push(null);
    }
}
/// Two Duplex streams joined: what one writes the other reads.
function duplexPair(options) {
    const a = new DuplexSide(options), b = new DuplexSide(options);
    a[kOther] = b;
    b[kOther] = a;
    return [a, b];
}

// ---- web streams ----
function readableFromWeb(readableStream, options) {
    const reader = readableStream.getReader();
    return new Readable(Object.assign({}, options, {
        read() {
            reader.read().then(({ done, value }) => this.push(done ? null : options && options.objectMode ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength)),
                (e) => this.destroy(e));
        },
        destroy(err, cb) { reader.cancel(err).then(() => cb(err), () => cb(err)); },
    }));
}
function readableToWeb(readable) {
    return new ReadableStream({
        start(controller) {
            readable.on('data', (chunk) => {
                controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                if (controller.desiredSize <= 0) readable.pause();
            });
            readable.on('end', () => controller.close());
            readable.on('error', (e) => controller.error(e));
            readable.pause();
        },
        pull() { readable.resume(); },
        cancel(reason) { readable.destroy(reason); },
    });
}
function writableFromWeb(writableStream, options) {
    const writer = writableStream.getWriter();
    return new Writable(Object.assign({}, options, {
        write(chunk, encoding, cb) { writer.write(chunk).then(() => cb(), cb); },
        final(cb) { writer.close().then(() => cb(), cb); },
        destroy(err, cb) {
            if (err) writer.abort(err).then(() => cb(err), () => cb(err));
            else cb();
        },
    }));
}
function writableToWeb(writable) {
    return new WritableStream({
        write(chunk) { return new Promise((resolve, reject) => writable.write(chunk, (e) => (e ? reject(e) : resolve()))); },
        close() { return new Promise((resolve, reject) => { Stream.finished(writable, (e) => (e ? reject(e) : resolve())); writable.end(); }); },
        abort(reason) { writable.destroy(reason); },
    });
}

module.exports = {
    compose, duplexPair, readableFromWeb, readableToWeb, writableFromWeb, writableToWeb,
    duplexFromWeb(pair, options) { return duplexify(writableFromWeb(pair.writable, options), readableFromWeb(pair.readable, options)); },
    duplexToWeb(duplex) { return { writable: writableToWeb(duplex), readable: readableToWeb(duplex) }; },
};
