// Bun.listen and Bun.connect (match-bun.md T13-09): TCP sockets with Bun's callbacks (open, data, drain, end, close,
// error, timeout, connectError), on node:net, and with `tls` on node:tls (then also `handshake`). A socket's `data` is the
// program's own; `write` gives the bytes taken.
'use strict';

const net = () => require('node/net');
const kSocket = Symbol('socket');

/// Bun's TLS options as node:tls's: { ca, cert, key, ... }, `serverName` as `servername`, files as their text.
function nodeTls(tls) {
    if (tls === true) return {};
    const { bunSettings } = require('internal/tls_options');
    const s = bunSettings(tls);
    const out = { ...tls, servername: s.serverName };
    for (const name of ['ca', 'cert', 'key']) out[name] = s[name] || undefined;
    return out;
}

class Socket {
    constructor(sock, handlers, data, binaryType) {
        this[kSocket] = sock;
        this._handlers = handlers;
        this._binaryType = binaryType || 'buffer';
        this.data = data;
        this._state = 0;  // 0 connecting, 1 open, -1 closed
    }
    get readyState() { return this._state === 1 ? (this[kSocket].writable ? 1 : 2) : this._state; }
    get remoteAddress() { return this[kSocket].remoteAddress; }
    get remotePort() { return this[kSocket].remotePort; }
    get localAddress() { return this[kSocket].localAddress; }
    get localPort() { return this[kSocket].localPort; }
    get bytesWritten() { return this[kSocket].bytesWritten; }
    get alpnProtocol() { return this[kSocket].alpnProtocol || false; }
    get authorized() { return this[kSocket].authorized === true; }
    write(data, offset, length) {
        if (this._state !== 1 || !this[kSocket].writable) return -1;
        let bytes = typeof data === 'string' ? Buffer.from(data) : data instanceof ArrayBuffer ? Buffer.from(data)
            : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        if (offset !== undefined) bytes = bytes.subarray(offset, length === undefined ? undefined : offset + length);
        this[kSocket].write(bytes);
        return bytes.length;
    }
    end(data, offset, length) {
        let n = 0;
        if (data !== undefined) n = this.write(data, offset, length);
        // As Bun: the socket closes once what was written is sent (no half-open state).
        const sock = this[kSocket];
        sock.end(() => sock.destroy());
        return n;
    }
    flush() {}
    shutdown(halfClose) { this[kSocket].end(); void halfClose; }
    terminate() { this[kSocket].destroy(); }
    timeout(seconds) { this[kSocket].setTimeout(seconds * 1000); }
    setNoDelay(on = true) { this[kSocket].setNoDelay(on); return true; }
    setKeepAlive(on = true, delay = 0) { this[kSocket].setKeepAlive(on, delay); return true; }
    ref() { this[kSocket].ref(); }
    unref() { this[kSocket].unref(); }
    reload(options) { if (options && options.socket) this._handlers = options.socket; }
    getAuthorizationError() { return this[kSocket].encrypted ? this[kSocket]._verifyError() : null; }
    getServername() { return this[kSocket].servername || undefined; }
    setServername(name) { this[kSocket].setServername(name); }
    getTLSVersion() { const i = this[kSocket].encrypted ? this[kSocket]._info() : null; return i ? i.version : null; }
    getPeerCertificate(detailed) { return this[kSocket].encrypted ? this[kSocket].getPeerCertificate(detailed) || undefined : undefined; }
    getPeerX509Certificate() { return this[kSocket].encrypted ? this[kSocket].getPeerX509Certificate() : undefined; }
    getCertificate() { return this[kSocket].encrypted ? this[kSocket].getCertificate() || undefined : undefined; }
    getX509Certificate() { return this[kSocket].encrypted ? this[kSocket].getX509Certificate() : undefined; }
    getCipher() { const i = this[kSocket].encrypted ? this[kSocket]._info() : null; return i ? { name: i.cipher, standardName: i.standardName, version: i.version } : undefined; }
    getEphemeralKeyInfo() { return this[kSocket].encrypted ? this[kSocket].getEphemeralKeyInfo() : undefined; }
    isSessionReused() { return this[kSocket].encrypted ? this[kSocket].isSessionReused() : false; }
    /// TLS from now on over this socket: [this socket, the TLS socket with handlers of its own].
    upgradeTLS(options) {
        if (this._state !== 1 || this[kSocket].encrypted) throw new TypeError('upgradeTLS needs an open socket without TLS');
        const plain = this[kSocket];
        plain.removeAllListeners('data');
        const sock = require('node/tls').connect({ ...nodeTls(options.tls), socket: plain });
        const secure = new Socket(sock, null, options.data, this._binaryType);
        secure._state = 1;
        const state = { handlers: options.socket || {} };
        wire(secure, () => state.handlers);
        call(state.handlers, 'open', secure);
        return [this, secure];
    }
}

function call(handlers, name, ...args) {
    const fn = handlers && handlers[name];
    if (typeof fn === 'function') return fn(...args);
}

/// node:net events made into Bun's callbacks.
function wire(socket, getHandlers) {
    const sock = socket[kSocket];
    sock.on('data', (chunk) => {
        const h = getHandlers();
        let data = chunk;
        if (socket._binaryType === 'arraybuffer') data = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.length);
        else if (socket._binaryType === 'uint8array') data = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length);
        call(h, 'data', socket, data);
    });
    sock.on('drain', () => call(getHandlers(), 'drain', socket));
    sock.on('end', () => {
        call(getHandlers(), 'end', socket);
        if (!sock.writableEnded) sock.end();
    });
    sock.on('timeout', () => call(getHandlers(), 'timeout', socket));
    let error;
    // TLS: the end of the handshake, good or not. A refused certificate of a peer that may pass is told as well.
    let shaking = sock.encrypted === true;
    if (shaking) {
        sock.once('secure', () => {
            shaking = false;
            call(getHandlers(), 'handshake', socket, true, sock._verifyError());
        });
    }
    sock.on('error', (e) => {
        if (shaking) {
            shaking = false;
            call(getHandlers(), 'handshake', socket, false, e);
            return;
        }
        error = e;
        call(getHandlers(), 'error', socket, e);
    });
    sock.on('close', () => {
        if (socket._state === -1) return;
        socket._state = -1;
        call(getHandlers(), 'close', socket, error);
    });
}

function listen(options = {}) {
    const handlers = options.socket || {};
    if (options.unix === undefined && options.port === undefined) throw new TypeError('Expected "port" or "unix"');
    const state = { handlers };
    const open = new Set();
    const tls = options.tls ? nodeTls(options.tls) : undefined;
    const accept = (sock) => {
        open.add(sock);
        sock.once('close', () => open.delete(sock));
        const socket = new Socket(sock, null, options.data, options.binaryType);
        socket._state = 1;
        wire(socket, () => state.handlers);
        call(state.handlers, 'open', socket);
    };
    const server = tls ? require('node/tls').createServer({ ...tls, allowHalfOpen: true }) : net().createServer({ allowHalfOpen: true });
    server.on('connection', accept);
    let error = null;
    server.on('error', (e) => { error = e; });
    // Bun binds before listen returns: the port is known at once.
    if (options.unix !== undefined) {
        // As Bun 1.4: a path that exists is in use.
        if (require('node/fs').existsSync(String(options.unix))) {
            throw Object.assign(new Error(`Failed to listen at ${options.unix}`), { code: 'EADDRINUSE', syscall: 'listen', errno: -98 });
        }
        server.listen(options.unix);
    }
    else server.listen(Number(options.port) || 0, options.hostname || '0.0.0.0');
    if (error) throw error;
    return new (class TCPSocketListener {
        get port() { const a = server.address(); return a && typeof a === 'object' ? a.port : undefined; }
        get hostname() { return options.hostname || '0.0.0.0'; }
        get unix() { return options.unix; }
        get data() { return options.data; }
        stop(closeActive) {
            server.close();
            if (closeActive) for (const s of open) s.destroy();
        }
        ref() { server.ref(); }
        unref() { server.unref(); }
        reload(next) { if (next && next.socket) state.handlers = next.socket; }
    })();
}

function connect(options = {}) {
    return new Promise((resolve, reject) => {
        const handlers = options.socket || {};
        const state = { handlers };
        const opts = options.unix !== undefined ? { path: options.unix, allowHalfOpen: true }
            : { host: options.hostname || 'localhost', port: Number(options.port), allowHalfOpen: true };
        // (A socket with TLS is open once TCP is; `handshake` follows.)
        const sock = options.tls ? require('node/tls').connect({ ...nodeTls(options.tls), ...opts }) : net().connect(opts);
        const socket = new Socket(sock, null, options.data, options.binaryType);
        let opened = false;
        sock.once('connect', () => {
            opened = true;
            socket._state = 1;
            wire(socket, () => state.handlers);
            call(state.handlers, 'open', socket);
            resolve(socket);
        });
        sock.once('error', (e) => {
            if (opened) return;
            const err = new Error('Failed to connect');
            err.code = e.code;
            err.errno = e.errno;
            err.syscall = 'connect';
            if (typeof handlers.connectError === 'function') {
                handlers.connectError(socket, err);
                resolve(socket);
            } else {
                reject(err);
            }
        });
    });
}

module.exports = { listen, connect };
