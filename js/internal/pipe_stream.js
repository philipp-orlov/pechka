// Streams over a descriptor the loop watches (native.io): a child's stdio, process.stdin.
'use strict';

const { Readable, Writable } = require('node/stream');
const io = native.io;
const { uvException } = require('internal/errors');

class FdReadable extends Readable {
    constructor(fd, options) {
        super(options);
        this.fd = fd;
        this._reading = false;
        this._closed = false;
        this.bytesRead = 0;
    }
    _read() {
        if (this._reading || this._closed) return;
        this._reading = true;
        io.readStart(this.fd, (chunk) => {
            if (chunk === null) {
                this._reading = false;
                this._eof = true;
                this.push(null);
                this.emit('_eof');
                return;
            }
            if (typeof chunk === 'number') {
                this._reading = false;
                this._eof = true;
                this.emit('_eof');
                this.destroy(uvException(chunk, 'read'));
                return;
            }
            this.bytesRead += chunk.length;
            if (!this.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))) {
                this._reading = false;
                io.readStop(this.fd);
            }
        });
    }
    _destroy(err, cb) {
        if (!this._closed) {
            this._closed = true;
            io.close(this.fd);
        }
        cb(err);
    }
    ref() { return this; }
    unref() { return this; }
}

class FdWritable extends Writable {
    constructor(fd, options) {
        super(options);
        this.fd = fd;
        this._closed = false;
        this.bytesWritten = 0;
    }
    _write(chunk, encoding, cb) {
        io.write(this.fd, chunk, (err) => {
            if (err !== null && err !== undefined) return cb(uvException(err, 'write'));
            this.bytesWritten += chunk.length;
            cb();
        });
    }
    _final(cb) {
        this._closed = true;
        io.close(this.fd);
        cb();
    }
    _destroy(err, cb) {
        if (!this._closed) {
            this._closed = true;
            io.close(this.fd);
        }
        cb(err);
    }
    ref() { return this; }
    unref() { return this; }
}

module.exports = { FdReadable, FdWritable };
