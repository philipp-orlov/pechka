// node:net: TCP sockets (a Duplex) and servers on libnet (natives_net.cpp), and the address helpers. Unix sockets: not yet.
'use strict';

const adopt = require('internal/adopt');
const { codes, makeError } = require('internal/errors');
const diagnostics = require('internal/diagnostics');

const EventEmitter = require('node/events');
const v4Seg = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])';
const v4Str = `(?:${v4Seg}\\.){3}${v4Seg}`;
const IPv4Reg = new RegExp(`^${v4Str}$`);
const v6Seg = '(?:[0-9a-fA-F]{1,4})';
const IPv6Reg = new RegExp('^(?:' +
    `(?:${v6Seg}:){7}(?:${v6Seg}|:)|` +
    `(?:${v6Seg}:){6}(?:${v4Str}|:${v6Seg}|:)|` +
    `(?:${v6Seg}:){5}(?::${v4Str}|(?::${v6Seg}){1,2}|:)|` +
    `(?:${v6Seg}:){4}(?:(?::${v6Seg}){0,1}:${v4Str}|(?::${v6Seg}){1,3}|:)|` +
    `(?:${v6Seg}:){3}(?:(?::${v6Seg}){0,2}:${v4Str}|(?::${v6Seg}){1,4}|:)|` +
    `(?:${v6Seg}:){2}(?:(?::${v6Seg}){0,3}:${v4Str}|(?::${v6Seg}){1,5}|:)|` +
    `(?:${v6Seg}:){1}(?:(?::${v6Seg}){0,4}:${v4Str}|(?::${v6Seg}){1,6}|:)|` +
    `(?::(?:(?::${v6Seg}){0,5}:${v4Str}|(?::${v6Seg}){1,7}|:))` +
    ')(?:%[0-9a-zA-Z-.:]{1,})?$');

const isIPv4 = (s) => IPv4Reg.test(String(s));
const isIPv6 = (s) => IPv6Reg.test(String(s));
const isIP = (s) => (isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0);

const nnet = native.net;
const { Duplex } = require('node/stream');

function errnoError(code, syscall, address, port) {
    const [name, message] = native.fs.errname(-code);
    const e = new Error(`${syscall} ${name}${address !== undefined ? ` ${address}${port !== undefined ? ':' + port : ''}` : ''}`);
    e.errno = -code;
    e.code = name;
    e.syscall = syscall;
    if (address !== undefined) e.address = address;
    if (port !== undefined) e.port = port;
    void message;
    return e;
}

function normalizeConnectArgs(args) {
    let options = {}, cb;
    if (args.length && typeof args[args.length - 1] === 'function') cb = args[args.length - 1];
    const a = args[0];
    if (a !== null && typeof a === 'object') options = Object.assign({}, a);
    else if (typeof a === 'string' && !/^\d+$/.test(a)) options = { path: a };
    else { options.port = a; if (typeof args[1] === 'string') options.host = args[1]; }
    return [options, cb];
}

class Socket extends Duplex {
    constructor(options = {}) {
        super({ allowHalfOpen: !!options.allowHalfOpen, emitClose: false, autoDestroy: true, decodeStrings: false,
            readable: options.readable, readableHighWaterMark: options.readableHighWaterMark, writableHighWaterMark: options.writableHighWaterMark });
        this._id = null;
        this._handleId = options._socketId === undefined ? null : options._socketId;
        this.connecting = false;
        this._pendingEnd = false;
        this.bytesRead = 0;
        this._bytesWritten = 0;
        this._timeout = 0;
        this._timer = null;
        this._refed = true;
        if (this._handleId !== null) this._attach(this._handleId);
    }
    get bytesWritten() { return this._bytesWritten; }
    get pending() { return this._id === null; }
    get readyState() {
        if (this.connecting) return 'opening';
        if (this.readable && this.writable) return 'open';
        if (this.readable) return 'readOnly';
        if (this.writable) return 'writeOnly';
        return 'closed';
    }
    _attach(id) {
        this._id = id;
        // What was asked before the connection was there (as Node, which keeps it until then).
        if (this._noDelay !== undefined) nnet.setNoDelay(id, this._noDelay);
        if (this._keepAlive !== undefined) nnet.setKeepAlive(id, this._keepAlive[0], this._keepAlive[1]);
        this._readAddresses(id);
        nnet.read(id, (data) => this._onData(data));
        if (this.isPaused() && this.readableFlowing === false) nnet.pause(id);
        if (!this._refed) nnet.ref(id, false, false);
    }
    _readAddresses(id) {
        const a = nnet.addresses(id);
        if (!a) return;
        this.localAddress = a[0]; this.localPort = a[1];
        this.remoteAddress = a[2]; this.remotePort = a[3];
        this.remoteFamily = a[4];
    }
    /// pechka's clients (Bun.redis, Bun.sql): the bytes read go to fn(buffer), not through the stream. The end of the
    /// stream and errors go as before.
    /// raw: fn gets the bytes as native code made them (a Uint8Array), not as a Buffer.
    _direct(fn, raw) {
        this._directFn = fn;
        this._directRaw = raw === true;
        this._directDone = (err) => { if (err) this.destroy(errnoError(err, 'write')); };
        this.resume();  // flowing, so that the end of the stream is seen and closes the socket
    }
    /// A write of theirs straight to the socket; through the stream while it still holds bytes, so that none overtakes.
    _writeDirect(data) {
        if (this._id === null || this.writableLength > 0 || this.destroyed) { this.write(data); return; }
        this._bytesWritten += data.length;
        nnet.write(this._id, data, this._directDone, true);  // called back only when the write failed
    }
    _onData(data) {
        if (this._timeout > 0) this._touch();
        if (data === null) {
            this.push(null);
            this.read(0);  // the end is seen with no reader too (as Node)
            // Both sides ended, and bytes nobody read hold back 'end': the socket does not keep the process (as Bun).
            if (!this.readableEnded && this.writableFinished && !this.allowHalfOpen && this._id !== null) nnet.ref(this._id, false, false);
            return;
        }
        if (typeof data === 'number') { this.destroy(errnoError(-data, 'read')); return; }
        this.bytesRead += data.length;
        if (this._directFn !== undefined) { this._directFn(this._directRaw ? data : adopt(data)); return; }
        // The connection of an HTTP server: past the stream while nobody else listens and nothing waits in it.
        const http = this._http, state = this._readableState;
        if (http !== undefined && state.flowing && state.length === 0 && !state.sync && this._events.data === http.listeners.data) http.onData(adopt(data));
        else if (!this.push(adopt(data))) nnet.pause(this._id);
    }
    _read() { if (this._id !== null) nnet.resume(this._id); }
    _write(chunk, encoding, cb) {
        if (this._id === null) { this.once('connect', () => this._write(chunk, encoding, cb)); return; }
        if (this._http !== undefined) this._http.flush();
        const data = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk;
        this._bytesWritten += data.length;
        if (this._timeout > 0) this._touch();
        const done = (err) => cb(err ? errnoError(err, 'write') : null);
        const result = nnet.write(this._id, data, done);
        if (typeof result === 'number') done(result);  // written at once
    }
    /// Whether a write may go past the stream: nothing waits in it, and it takes writes.
    _clear() {
        const w = this._writableState;
        return this._id !== null && w.length === 0 && !w.writing && w.corked === 0 && !w.ending && !w.destroyed && w.errored === null;
    }
    /// Writes an HTTP response at once: the head (latin1), the body (text, bytes or null; `size` bytes) and what follows it.
    /// Gives the error (0: none) of a write that is done, else true, and done(error) comes later.
    _writeParts(head, body, size, tail, done) {
        this._bytesWritten += head.length + size + tail.length;
        if (this._timeout > 0) this._touch();
        return nnet.writeParts(this._id, head, body, tail, done);
    }
    _final(cb) {
        if (this._id === null) { this.once('connect', () => this._final(cb)); return; }
        if (this._http !== undefined) this._http.flush();
        // (Already gone: ENOTCONN, and ECONNRESET on Windows after the peer's reset.)
        const done = (err) => cb(err && err !== native.fs.errno.ENOTCONN && err !== native.fs.errno.ECONNRESET ? errnoError(err, 'shutdown') : null);
        const result = nnet.shutdown(this._id, done);
        if (typeof result === 'number') done(result);
    }
    _destroy(err, cb) {
        this._clearTimer();
        if (this._handedOver) { cb(err); return; }  // its native socket went to a TLSSocket
        if (this._id !== null) nnet.close(this._id);
        else if (this._connectId !== undefined) nnet.close(this._connectId);
        this._id = null;
        this.connecting = false;
        cb(err);
        process.nextTick(() => this.emit('close', !!err));
    }
    connect(...args) {
        const [options, cb] = normalizeConnectArgs(args);
        if (options.path) {
            // A unix domain socket.
            const p = require('node/path').resolve(String(options.path));
            if (cb) this.once('connect', cb);
            this.connecting = true;
            this._connectId = nnet.connect(p, 0, options.timeout, (err) => {
                if (this.destroyed) return;
                this.connecting = false;
                if (err) { this.destroy(errnoError(err, 'connect', p)); return; }
                this._attach(this._connectId);
                this.emit('connect');
                this.emit('ready');
            });
            return this;
        }
        const port = Number(options.port);
        if (!(port >= 0 && port < 65536) || options.port === undefined || options.port === null || options.port === '') {
            const e = new RangeError(`Port should be >= 0 and < 65536. Received ${options.port}.`);
            e.code = 'ERR_SOCKET_BAD_PORT';
            throw e;
        }
        const host = options.host || 'localhost';
        if (cb) this.once('connect', cb);
        this.connecting = true;
        this._connectId = nnet.connect(host, port, options.timeout, (err, message) => {
            if (this.destroyed) return;
            this.connecting = false;
            if (err) {
                const e = err === -3008 ? Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host })
                    : errnoError(err, 'connect', host === 'localhost' ? '127.0.0.1' : host, port);
                this.destroy(e);
                return;
            }
            this._attach(this._connectId);
            this.emit('connect');
            this.emit('ready');
        });
        if (!this._refed) nnet.ref(this._connectId, false, false);
        return this;
    }
    setNoDelay(on = true) {
        if (this._id !== null) nnet.setNoDelay(this._id, on);
        else this._noDelay = Boolean(on);
        return this;
    }
    setKeepAlive(on = false, delay = 0) {
        if (this._id !== null) nnet.setKeepAlive(this._id, on, Math.floor(delay / 1000));
        else this._keepAlive = [Boolean(on), Math.floor(delay / 1000)];
        return this;
    }
    setTimeout(ms, cb) {
        this._timeout = ms;
        if (cb) { if (ms === 0) this.removeListener('timeout', cb); else this.once('timeout', cb); }
        this._touch();
        return this;
    }
    _touch() {
        this._clearTimer();
        if (this._timeout > 0 && !this.destroyed) {
            this._timer = setTimeout(() => this.emit('timeout'), this._timeout);
            if (this._timer.unref) this._timer.unref();
        }
    }
    _clearTimer() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } }
    address() { return this._id === null ? {} : { address: this.localAddress, family: this.remoteFamily || 'IPv4', port: this.localPort }; }
    ref() { this._refed = true; const id = this._id !== null ? this._id : this._connectId; if (id !== undefined && id !== null) nnet.ref(id, true, false); return this; }
    unref() { this._refed = false; const id = this._id !== null ? this._id : this._connectId; if (id !== undefined && id !== null) nnet.ref(id, false, false); return this; }
    resetAndDestroy() { return this.destroy(); }
    /// Ends the socket, and destroys it when what was written is out.
    destroySoon() {
        if (this.writable) this.end();
        if (this.writableFinished) this.destroy();
        else this.once('finish', this.destroy);
    }
    get bufferSize() { return this.writableLength; }
    get localFamily() { return this.localAddress ? (isIPv6(this.localAddress) ? 'IPv6' : 'IPv4') : undefined; }
}

class Server extends EventEmitter {
    constructor(options, listener) {
        super();
        if (typeof options === 'function') { listener = options; options = {}; }
        this._options = options || {};
        if (listener) this.on('connection', listener);
        this._id = null;
        this._port = null;
        this._host = null;
        this._connections = new Set();
        this.listening = false;
        this.maxConnections = undefined;
    }
    listen(...args) {
        const first = args[0], cb = args.find((a) => typeof a === 'function');
        let options;
        if (first !== null && typeof first === 'object') options = first;
        else if (typeof first === 'string' && !(first >= 0)) options = { path: first };
        else options = { port: typeof first === 'function' ? 0 : first, host: typeof args[1] === 'string' ? args[1] : undefined };
        const host = options.host || undefined;
        let port = options.port, socketPath;
        if (port === null || (port === undefined && 'port' in options)) port = 0;
        if (typeof port === 'number' || typeof port === 'string') {
            if ((typeof port === 'string' && port.trim() === '') || !(port >= 0 && port < 65536) || Number(port) !== Math.floor(port))
                throw makeError(RangeError, 'ERR_SOCKET_BAD_PORT', `options.port should be >= 0 and < 65536. Received type ${typeof port} (${typeof port === 'string' ? `'${port}'` : port}).`);
            port = Number(port);
        } else if (typeof options.path === 'string') {
            socketPath = options.path;
        } else {
            throw codes.ERR_INVALID_ARG_VALUE('options', options, 'port' in options || 'path' in options ? undefined : 'must have the property "port" or "path"');
        }
        diagnostics.publish('tracing:net.server.listen:asyncStart', { server: this, options });
        const listening = () => {
            this.listening = true;
            diagnostics.publish('tracing:net.server.listen:asyncEnd', { server: this });
            process.nextTick(() => this.emit('listening'));
            return this;
        };
        const failed = (error) => {
            diagnostics.publish('tracing:net.server.listen:error', { server: this, error });
            process.nextTick(() => this.emit('error', error));
            return this;
        };
        if (socketPath !== undefined) {
            if (cb) this.once('listening', cb);
            const p = require('node/path').resolve(socketPath);
            const r = nnet.listen(p, 0, (socketId) => this._onConnection(socketId), this._tlsOptions);
            if (r[0] < 0) {
                const E = native.fs.errno;
                return failed(errnoError(-r[0] === E.EPERM ? E.EADDRINUSE : -r[0], 'listen', p));  // a path already there
            }
            this._id = r[0];
            this._path = p;
            return listening();
        }
        if (cb) this.once('listening', cb);
        const hostname = host === undefined || host === '::' ? '0.0.0.0' : host === 'localhost' ? '127.0.0.1' : host;
        const r = nnet.listen(hostname, port, (socketId) => this._onConnection(socketId), this._tlsOptions);
        if (r[0] === -1 && r.length > 1) return failed(Object.assign(new Error(r[1]), { code: 'ERR_OSSL_PEM' }));
        if (r[0] < 0) {
            const e = errnoError(-r[0], 'listen', host || '::', port);
            e.message = `listen ${e.code}: ${native.fs.errname(r[0])[1]} ${e.address}:${port}`;
            return failed(e);
        }
        this._id = r[0];
        this._port = r[1];
        this._host = host === undefined ? '::' : host;
        return listening();
    }
    _onConnection(socketId) {
        if (this.maxConnections !== undefined && this._connections.size >= this.maxConnections) { nnet.close(socketId); return; }
        const socket = this._makeSocket(socketId);
        socket.server = this;
        this._connections.add(socket);
        socket.once('close', () => { this._connections.delete(socket); this._maybeClosed(); });
        if (this._options.noDelay) socket.setNoDelay(true);
        this._announce(socket);
        diagnostics.publish('net.server.socket', { socket });
    }
    _announce(socket) { this.emit('connection', socket); }
    _makeSocket(socketId) {
        return new Socket({ _socketId: socketId, allowHalfOpen: !!this._options.allowHalfOpen });
    }
    address() {
        if (!this.listening) return null;
        if (this._path) return this._path;
        const family = this._host.includes(':') ? 'IPv6' : 'IPv4';
        return { address: this._host, family, port: this._port };
    }
    close(cb) {
        // A unix socket's file goes with its server, as in node.
        if (this._path && this.listening) { try { require('node/fs').unlinkSync(this._path); } catch {} }
        if (cb) this.once('close', cb);
        if (this._id !== null) { nnet.closeServer(this._id); this._id = null; }
        if (!this.listening) {
            if (cb) process.nextTick(() => cb(Object.assign(new Error('Server is not running.'), { code: 'ERR_SERVER_NOT_RUNNING' })));
            return this;
        }
        this.listening = false;
        this._closing = true;
        this._maybeClosed();
        return this;
    }
    _maybeClosed() { if (this._closing && this._connections.size === 0) { this._closing = false; process.nextTick(() => this.emit('close')); } }
    getConnections(cb) { process.nextTick(cb, null, this._connections.size); return this; }
    ref() { if (this._id !== null) nnet.ref(this._id, true, true); return this; }
    unref() { if (this._id !== null) nnet.ref(this._id, false, true); return this; }
    [Symbol.asyncDispose]() { return new Promise((r) => this.close(() => r())); }
}

function connect(...args) {
    const [options, cb] = normalizeConnectArgs(args);
    const socket = new Socket(options);
    diagnostics.publish('net.client.socket', { socket });
    if (options.timeout) socket.setTimeout(options.timeout);
    return socket.connect(options, cb);
}

/// An address as one whole number, to compare addresses and to test a subnet's bits.
function addressNumber(address, family) {
    if (family === 'ipv4') return address.split('.').reduce((n, part) => n * 256n + BigInt(part), 0n);
    const [head, tail] = address.split('::');
    const groups = (s) => (s ? s.split(':') : []);
    const parts = tail === undefined ? groups(head) : [...groups(head), ...Array(8 - groups(head).length - groups(tail).length).fill('0'), ...groups(tail)];
    return parts.reduce((n, part) => n * 65536n + BigInt(parseInt(part, 16)), 0n);
}

class SocketAddress {
    #address; #port; #family; #flowlabel;
    constructor(options = {}) {
        const family = options.family === undefined ? 'ipv4' : String(options.family).toLowerCase();
        if (family !== 'ipv4' && family !== 'ipv6') throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('options.family', options.family);
        const address = options.address === undefined ? (family === 'ipv6' ? '::' : '127.0.0.1') : options.address;
        const port = options.port === undefined ? 0 : options.port;
        if (typeof port !== 'number' || !(port >= 0 && port <= 65535)) {
            const e = new RangeError(`The "options.port" argument must be a valid IP port number. Got type ${typeof port} (${port}).`);
            e.code = 'ERR_SOCKET_BAD_PORT';
            throw e;
        }
        if ((family === 'ipv6' ? isIPv6 : isIPv4)(address) === false) {
            const e = new Error('Invalid socket address');
            e.code = 'ERR_INVALID_ADDRESS';
            throw e;
        }
        this.#address = address; this.#port = port; this.#family = family; this.#flowlabel = options.flowlabel || 0;
    }
    get address() { return this.#address; }
    get port() { return this.#port; }
    get family() { return this.#family; }
    get flowlabel() { return this.#flowlabel; }
    toJSON() { return { address: this.#address, family: this.#family, port: this.#port, flowlabel: this.#flowlabel }; }
    static isSocketAddress(value) { return value instanceof SocketAddress; }
    /// "1.2.3.4:80" or "[::1]:80" as a SocketAddress; undefined when the text is neither.
    static parse(input) {
        const m = /^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/.exec(input) || /^([0-9.]+)(?::(\d+))?$/.exec(input);
        if (!m || !isIP(m[1])) return undefined;
        return new SocketAddress({ address: m[1], port: m[2] ? Number(m[2]) : 0, family: isIPv6(m[1]) ? 'ipv6' : 'ipv4' });
    }
}

/// Addresses, ranges and subnets to refuse; `check` says if an address is in one of them.
class BlockList {
    #rules = [];  // { text, family, test(number) }, the newest first
    #add(text, family, test) { this.#rules.unshift({ text, family, test }); }
    static #parts(address, family) {
        if (address instanceof SocketAddress) return [address.address, address.family];
        return [address, family === undefined ? 'ipv4' : String(family).toLowerCase()];
    }
    addAddress(address, family) {
        [address, family] = BlockList.#parts(address, family);
        const n = addressNumber(address, family);
        this.#add(`Address: ${family === 'ipv4' ? 'IPv4' : 'IPv6'} ${address}`, family, (a) => a === n);
    }
    addRange(start, end, family) {
        let endFamily;
        [start, family] = BlockList.#parts(start, family);
        [end, endFamily] = BlockList.#parts(end, family);
        const lo = addressNumber(start, family), hi = addressNumber(end, endFamily);
        if (lo > hi) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('start', start, 'must come before end');
        this.#add(`Range: ${family === 'ipv4' ? 'IPv4' : 'IPv6'} ${start}-${end}`, family, (a) => a >= lo && a <= hi);
    }
    addSubnet(network, prefix, family) {
        [network, family] = BlockList.#parts(network, family);
        const bits = family === 'ipv4' ? 32 : 128;
        if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) throw require('internal/errors').codes.ERR_OUT_OF_RANGE('prefix', `>= 0 && <= ${bits}`, prefix);
        const shift = BigInt(bits - prefix), n = addressNumber(network, family) >> shift;
        this.#add(`Subnet: ${family === 'ipv4' ? 'IPv4' : 'IPv6'} ${network}/${prefix}`, family, (a) => a >> shift === n);
    }
    check(address, family) {
        [address, family] = BlockList.#parts(address, family);
        if (!(family === 'ipv6' ? isIPv6 : isIPv4)(address)) return false;
        const n = addressNumber(address, family);
        return this.#rules.some((r) => r.family === family && r.test(n));
    }
    get rules() { return this.#rules.map((r) => r.text); }
    static isBlockList(value) { return value instanceof BlockList; }
}

let autoSelectFamily = true, autoSelectTimeout = 500;

for (const C of [Socket, Server]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

module.exports = {
    isIP, isIPv4, isIPv6, Socket, Stream: Socket, Server, SocketAddress, BlockList,
    createServer: (options, listener) => new Server(options, listener),
    connect, createConnection: connect,
    getDefaultAutoSelectFamily: () => autoSelectFamily, setDefaultAutoSelectFamily(value) { autoSelectFamily = Boolean(value); },
    getDefaultAutoSelectFamilyAttemptTimeout: () => autoSelectTimeout,
    setDefaultAutoSelectFamilyAttemptTimeout(value) { autoSelectTimeout = Math.max(10, value); },
    _errnoError: errnoError,
    _normalizeArgs(args) { const [options, cb] = normalizeConnectArgs(args); return [options, cb === undefined ? null : cb]; },
    _setSimultaneousAccepts() { process.emitWarning('net._setSimultaneousAccepts() is deprecated and will be removed.', 'DeprecationWarning', 'DEP0121'); },
};
