// node:tty.
'use strict';
const { FdReadable } = require('internal/pipe_stream');
const { Socket } = require('node/net');

function isatty(fd) { return Number.isInteger(fd) && fd >= 0 && native.isatty(fd); }

class ReadStream extends FdReadable {
    constructor(fd) {
        super(fd);
        this.isTTY = true;
        this.isRaw = false;
    }
    setRawMode(mode) { this.isRaw = !!mode; return this; }
}

class WriteStream extends Socket {
    constructor(fd) {
        super({ readable: false });
        this.fd = fd;
        this.isTTY = true;
    }
    _write(chunk, encoding, cb) { native.write(this.fd, chunk); cb(); }
    _final(cb) { cb(); }
    get columns() { return (native.terminalSize(this.fd) || [80, 24])[0]; }
    get rows() { return (native.terminalSize(this.fd) || [80, 24])[1]; }
    getWindowSize() { return native.terminalSize(this.fd) || [80, 24]; }
    getColorDepth(env = process.env) {
        if (env.FORCE_COLOR === '0' || env.NO_COLOR !== undefined) return 1;
        if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return 24;
        if (/-256(color)?$/i.test(env.TERM || '')) return 8;
        return env.TERM === 'dumb' ? 1 : 4;
    }
    hasColors(count = 16, env) {
        if (typeof count === 'object') { env = count; count = 16; }
        return 2 ** this.getColorDepth(env) >= count;
    }
    clearLine(dir, cb) { native.write(this.fd, dir < 0 ? '\x1b[1K' : dir > 0 ? '\x1b[0K' : '\x1b[2K'); if (cb) cb(); return true; }
    clearScreenDown(cb) { native.write(this.fd, '\x1b[0J'); if (cb) cb(); return true; }
    cursorTo(x, y, cb) {
        if (typeof y === 'function') { cb = y; y = undefined; }
        native.write(this.fd, y === undefined ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`);
        if (cb) cb();
        return true;
    }
    moveCursor(dx, dy, cb) {
        let s = '';
        if (dx) s += dx > 0 ? `\x1b[${dx}C` : `\x1b[${-dx}D`;
        if (dy) s += dy > 0 ? `\x1b[${dy}B` : `\x1b[${-dy}A`;
        if (s) native.write(this.fd, s);
        if (cb) cb();
        return true;
    }
}

for (const C of [ReadStream, WriteStream]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

module.exports = { isatty, ReadStream, WriteStream };
