// fs.ReadStream and fs.WriteStream on the descriptor natives (reads and writes on the pool).
'use strict';

const { Readable, Writable } = require('node/stream');
const fsn = native.fs;
const { uvException } = require('internal/errors');

function flagsOf(f, fallback) { return require('node/fs')._internal.stringToFlags(f === undefined ? fallback : f); }

class ReadStream extends Readable {
    constructor(path, options) {
        if (typeof options === 'string') options = { encoding: options };
        options = Object.assign({ highWaterMark: 64 * 1024 }, options);
        super(options);
        this.path = path === null || path === undefined ? undefined : require('node/fs')._internal.toPath(path);
        this.fd = options.fd === undefined ? null : options.fd;
        this.flags = options.flags === undefined ? 'r' : options.flags;
        this.mode = options.mode === undefined ? 0o666 : options.mode;
        this.start = options.start;
        this.end = options.end === undefined ? Infinity : options.end;
        this.pos = this.start;
        this.bytesRead = 0;
        this.autoClose = options.autoClose !== false;
        this.pending = true;
    }
    _construct(cb) {
        if (this.fd !== null) { this.pending = false; cb(); return; }
        fsn.open(this.path, flagsOf(this.flags, 'r'), this.mode, (err, fd) => {
            if (err !== null && err !== undefined) return cb(uvException(err, 'open', this.path));
            this.fd = fd;
            this.pending = false;
            this.emit('open', fd);
            this.emit('ready');
            cb();
        });
    }
    _read(n) {
        if (this.pos !== undefined) n = Math.min(this.end - this.pos + 1, n);
        else n = Math.min(this.end - this.bytesRead + 1, n);
        if (n <= 0) { this.push(null); return; }
        const buf = Buffer.allocUnsafeSlow(n);
        fsn.read(this.fd, buf, 0, n, this.pos === undefined ? null : this.pos, (err, bytes) => {
            if (err !== null && err !== undefined) { this.destroy(uvException(err, 'read')); return; }
            if (bytes > 0) {
                if (this.pos !== undefined) this.pos += bytes;
                this.bytesRead += bytes;
                this.push(bytes === n ? buf : buf.subarray(0, bytes));
            } else {
                this.push(null);
            }
        });
    }
    _destroy(err, cb) {
        if (this.fd !== null && this.autoClose) {
            const fd = this.fd;
            this.fd = null;
            fsn.close(fd, (e) => { this.emit('close'); cb(err || (e ? uvException(e, 'close') : null)); });
        } else cb(err);
    }
    close(cb) { if (cb) this.once('close', cb); this.destroy(); }
}

class WriteStream extends Writable {
    constructor(path, options) {
        if (typeof options === 'string') options = { encoding: options };
        options = Object.assign({}, options);
        options.decodeStrings = true;
        super(options);
        this.path = path === null || path === undefined ? undefined : require('node/fs')._internal.toPath(path);
        this.fd = options.fd === undefined ? null : options.fd;
        this.flags = options.flags === undefined ? 'w' : options.flags;
        this.mode = options.mode === undefined ? 0o666 : options.mode;
        this.start = options.start;
        this.pos = this.start;
        this.bytesWritten = 0;
        this.autoClose = options.autoClose !== false;
        this.pending = true;
    }
    _construct(cb) {
        if (this.fd !== null) { this.pending = false; cb(); return; }
        fsn.open(this.path, flagsOf(this.flags, 'w'), this.mode, (err, fd) => {
            if (err !== null && err !== undefined) return cb(uvException(err, 'open', this.path));
            this.fd = fd;
            this.pending = false;
            this.emit('open', fd);
            this.emit('ready');
            cb();
        });
    }
    _write(chunk, encoding, cb) {
        const writeAll = (off) => {
            fsn.write(this.fd, chunk, off, chunk.length - off, this.pos === undefined ? null : this.pos, (err, n) => {
                if (err !== null && err !== undefined) return cb(uvException(err, 'write'));
                this.bytesWritten += n;
                if (this.pos !== undefined) this.pos += n;
                if (off + n < chunk.length) writeAll(off + n);
                else cb();
            });
        };
        writeAll(0);
    }
    _destroy(err, cb) {
        if (this.fd !== null && this.autoClose) {
            const fd = this.fd;
            this.fd = null;
            fsn.close(fd, (e) => { this.emit('close'); cb(err || (e ? uvException(e, 'close') : null)); });
        } else cb(err);
    }
    close(cb) {
        if (cb) this.once('close', cb);
        if (!this.writableEnded) this.end();
        else this.destroy();
    }
    destroySoon() { this.end(); }
}

function createReadStream(path, options) { return new ReadStream(path, options); }
function createWriteStream(path, options) { return new WriteStream(path, options); }

for (const C of [ReadStream, WriteStream]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

module.exports = { ReadStream, WriteStream, createReadStream, createWriteStream };
