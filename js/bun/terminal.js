// Bun.Terminal: a pseudo-terminal that Bun.spawn gives a child as its stdin, stdout and stderr. The program writes to
// the master and reads what the child prints from it. On Windows the terminal is a pseudo console (ConPTY): the master
// is two descriptors (`input` to write), and the console has no termios flags (they read as 0).
'use strict';

const { makeError } = require('internal/errors');
const io = native.io;

const kState = new WeakMap();  // Terminal -> its state

function closedError() { return new Error('Terminal is closed'); }
function stateOf(t) {
    const s = kState.get(t);
    if (s === undefined) throw new TypeError('Expected a Terminal');
    return s;
}
/// A count of columns or rows: a whole number from 1 to 65535.
function validSize(n) { return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535; }

function Terminal() {
    if (new.target === undefined) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', "Terminal constructor cannot be invoked without 'new'");
    const options = arguments[0];
    if (options === null || typeof options !== 'object') throw new Error('Terminal constructor requires an options object');
    if (options.name !== undefined && typeof options.name !== 'string') {
        throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "name" property must be of type string, got ${typeof options.name}`);
    }
    if (io.ptyOpen === undefined) throw new Error('Bun.Terminal is not supported on this platform yet');
    const r = io.ptyOpen(validSize(options.cols) ? options.cols : 80, validSize(options.rows) ? options.rows : 24);
    if (typeof r === 'number') throw require('internal/errors').uvException(r, 'openpty');
    const s = {
        master: r[0], slave: r[1], input: r.length > 2 ? r[2] : r[0], closed: false, ended: false, raw: false, drainQueued: false,
        data: typeof options.data === 'function' ? options.data : undefined,
        exit: typeof options.exit === 'function' ? options.exit : undefined,
        drain: typeof options.drain === 'function' ? options.drain : undefined,
    };
    kState.set(this, s);
    // The master is read from the start, also with no `data` function: a child must not wait on a full terminal.
    io.readStart(s.master, (chunk) => {
        if (chunk !== null && typeof chunk !== 'number') {
            if (s.data !== undefined) call(s.data, this, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
            return;
        }
        // The end: every holder of the slave closed it (Linux reports that as EIO).
        finish(this, s, chunk === null ? 0 : 1);
    });
}

function call(fn, a, b, c) {
    try { fn(a, b, c); } catch (e) { internal.onUncaught(e); }
}

/// The stream is over: `exit` hears it once, with 0 for an end and 1 for an error.
function finish(t, s, code) {
    if (s.ended) return;
    s.ended = true;
    io.readStop(s.master);
    if (s.exit !== undefined) call(s.exit, t, code, null);
}

const methods = {
    write(data) {
        const s = stateOf(this);
        if (s.closed) throw closedError();
        if (data === undefined) throw new Error('write() requires data argument');
        let bytes;
        if (typeof data === 'string') bytes = native.text.encodeUtf8(data);
        else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
        else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        else throw new Error('write() argument must be a string or ArrayBuffer');
        if (bytes.length === 0) return 0;
        io.write(s.input, bytes, () => {
            // One `drain` for the writes of a turn, after the turn.
            if (s.drain === undefined || s.drainQueued || s.closed) return;
            s.drainQueued = true;
            setImmediate(() => {
                s.drainQueued = false;
                if (!s.closed && io.pendingWrites(s.input) === 0) call(s.drain, this);
            });
        });
        return bytes.length;
    },
    resize(cols, rows) {
        const s = stateOf(this);
        if (s.closed) throw closedError();
        if (!validSize(cols)) throw new Error('resize() requires valid cols argument');
        if (!validSize(rows)) throw new Error('resize() requires valid rows argument');
        io.ptyResize(s.master, cols, rows);
    },
    setRawMode(enabled) {
        const s = stateOf(this);
        if (s.closed) throw closedError();
        io.ptyRaw(s.master, !!enabled);
    },
    ref() {
        const s = stateOf(this);
        if (!s.closed) io.readRef(s.master, true);
    },
    unref() {
        const s = stateOf(this);
        if (!s.closed) io.readRef(s.master, false);
    },
    close() {
        const s = stateOf(this);
        if (s.closed) return;
        s.closed = true;
        io.close(s.master);
        if (s.input !== s.master) io.close(s.input);
        if (s.slave >= 0) io.close(s.slave);
        s.slave = -1;
        if (!s.ended) {
            s.ended = true;
            if (s.exit !== undefined) call(s.exit, this, 0, null);
        }
    },
};

// The members in Bun's order: by name, the constructor last.
const proto = {};
const members = {};
for (const name of Object.keys(methods)) members[name] = { value: methods[name], writable: true, enumerable: false, configurable: true };
members.closed = { get() { return stateOf(this).closed; }, enumerable: false, configurable: true };
['inputFlags', 'outputFlags', 'localFlags', 'controlFlags'].forEach((name, index) => {
    members[name] = {
        get() {
            const s = stateOf(this);
            if (s.closed) return 0;
            const flags = io.ptyFlags(s.master);
            return typeof flags === 'number' ? 0 : flags[index];
        },
        set(value) {
            const s = stateOf(this);
            if (!s.closed) io.ptySetFlag(s.master, index, Number(value) >>> 0);
        },
        enumerable: false,
        configurable: true,
    };
});
for (const name of Object.keys(members).sort()) Object.defineProperty(proto, name, members[name]);
Object.defineProperty(proto, 'constructor', { value: Terminal, writable: true, enumerable: false, configurable: true });
Terminal.prototype = proto;
Object.defineProperty(proto, Symbol.asyncDispose, {
    value: function asyncDispose(_) { this.close(); return Promise.resolve(); }, writable: true, enumerable: false, configurable: true,
});
Object.defineProperty(proto, Symbol.toStringTag, { value: 'Terminal', configurable: true });

/// What Bun.spawn needs of its `terminal` option: the Terminal (made here from plain options) and the slave to give
/// the child. A terminal made here has no other holder of the slave: `release` closes it once the child has it, and
/// the stream then ends when the child does.
function forSpawn(option) {
    if (option instanceof Terminal) {
        const s = stateOf(option);
        if (s.closed) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'terminal is closed');
        return { terminal: option, slave: s.slave, own: false, release() {} };
    }
    const terminal = new Terminal(option);
    const s = stateOf(terminal);
    return { terminal, slave: s.slave, own: true, release() { io.close(s.slave); s.slave = -1; } };
}

/// Bun shows the members of the prototype, by name.
function inspectForm(t) {
    const shown = {};
    for (const name of Object.getOwnPropertyNames(proto)) if (name !== 'constructor') shown[name] = t[name];
    shown['[Symbol(Symbol.asyncDispose)]'] = proto[Symbol.asyncDispose];
    return shown;
}

if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
internal.inspectForms.set(proto, inspectForm);

module.exports = { Terminal, forSpawn };
