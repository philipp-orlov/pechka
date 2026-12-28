// node:dgram (match-bun.md T5-10): UDP sockets on libnet's UdpSocket (native.udp): bind, send (an implicit bind
// first), connect, 'message' with the sender's rinfo, broadcast, TTL, multicast, buffer sizes, ref and unref.
'use strict';

const adopt = require('internal/adopt');

const EventEmitter = require('node/events');
const nu = native.udp;

function sysError(rc, syscall, address, port) {
    const [code, text] = native.fs.errname(rc);
    const e = new Error(`${syscall} ${code}${address !== undefined ? ` ${address}${port !== undefined ? ':' + port : ''}` : ''}`);
    e.errno = rc;
    e.code = code;
    e.syscall = syscall;
    if (address !== undefined) e.address = address;
    if (port !== undefined) e.port = port;
    void text;
    return e;
}
function codeError(code, message, Base = Error) {
    const e = new Base(message);
    e.code = code;
    return e;
}

const kStates = { UNBOUND: 0, BINDING: 1, BOUND: 2 };

class Socket extends EventEmitter {
    constructor(options, listener) {
        super();
        const o = typeof options === 'string' ? { type: options } : options || {};
        if (o.type !== 'udp4' && o.type !== 'udp6')
            throw codeError('ERR_SOCKET_BAD_TYPE', 'Bad socket type specified. Valid types are: udp4, udp6', TypeError);
        this.type = o.type;
        this._family = o.type === 'udp6' ? 6 : 4;
        this._options = o;
        this._id = 0;
        this._state = kStates.UNBOUND;
        this._connected = false;
        this._queue = [];
        this._refed = true;
        if (typeof listener === 'function') this.on('message', listener);
        if (o.signal) {
            if (o.signal.aborted) process.nextTick(() => this.close());
            else o.signal.addEventListener('abort', () => this.close(), { once: true });
        }
    }

    _open() {
        if (this._id) return;
        const id = nu.open(this._family, Boolean(this._options.reuseAddr), Boolean(this._options.ipv6Only), (bytes, address, port, family) => {
            const msg = adopt(bytes);
            this.emit('message', msg, { address, family: family === 6 ? 'IPv6' : 'IPv4', port, size: msg.length });
        });
        if (id < 0) throw sysError(id, 'socket');
        this._id = id;
        if (!this._refed) nu.ref(id, false);
        if (this._options.recvBufferSize) nu.option(id, 'recvBufferSize', this._options.recvBufferSize);
        if (this._options.sendBufferSize) nu.option(id, 'sendBufferSize', this._options.sendBufferSize);
    }

    _lookup(address, cb) {
        if (!address) return cb(null, this._family === 6 ? '::' : '0.0.0.0');
        if (require('node/net').isIP(address)) return cb(null, address);
        const lookup = this._options.lookup || require('node/dns').lookup;
        lookup(address, { family: this._family }, (err, ip) => cb(err, ip));
    }

    bind(port, address, callback) {
        let exclusive;
        if (port !== null && typeof port === 'object') {
            callback = address;
            exclusive = port.exclusive;
            address = port.address;
            port = port.port;
        } else if (typeof port === 'function') {
            callback = port;
            port = 0;
            address = undefined;
        } else if (typeof address === 'function') {
            callback = address;
            address = undefined;
        }
        void exclusive;
        if (this._state !== kStates.UNBOUND) throw codeError('ERR_SOCKET_ALREADY_BOUND', 'Socket is already bound');
        this._state = kStates.BINDING;
        if (typeof callback === 'function') this.once('listening', callback);
        this._open();
        this._lookup(address, (err, ip) => {
            if (err) {
                this._state = kStates.UNBOUND;
                this.emit('error', err);
                return;
            }
            const rc = nu.bind(this._id, ip === '0.0.0.0' || ip === '::' ? '' : ip, Number(port) || 0);
            if (rc < 0) {
                this._state = kStates.UNBOUND;
                this.emit('error', sysError(rc, 'bind', ip, Number(port) || 0));
                return;
            }
            this._state = kStates.BOUND;
            this.emit('listening');
            for (const fn of this._queue.splice(0)) fn();
        });
        return this;
    }

    _whenBound(fn) {
        if (this._state === kStates.BOUND) return fn();
        this._queue.push(fn);
        if (this._state === kStates.UNBOUND) this.bind({ port: 0 });
    }

    connect(port, address, callback) {
        if (typeof address === 'function') { callback = address; address = undefined; }
        if (this._connected) throw codeError('ERR_SOCKET_DGRAM_IS_CONNECTED', 'Already connected');
        port = Number(port);
        if (!(port > 0 && port < 65536)) throw codeError('ERR_SOCKET_BAD_PORT', `Port should be > 0 and < 65536. Received ${port}.`, RangeError);
        if (typeof callback === 'function') this.once('connect', callback);
        this._whenBound(() => {
            this._lookup(address || (this._family === 6 ? '::1' : '127.0.0.1'), (err, ip) => {
                if (err) return this.emit('error', err);
                const rc = nu.connect(this._id, ip, port);
                if (rc < 0) return this.emit('error', sysError(rc, 'connect', ip, port));
                this._connected = true;
                this.emit('connect');
            });
        });
    }

    disconnect() {
        if (!this._connected) throw codeError('ERR_SOCKET_DGRAM_NOT_CONNECTED', 'Not connected');
        nu.disconnect(this._id);
        this._connected = false;
    }

    remoteAddress() {
        if (!this._connected) throw codeError('ERR_SOCKET_DGRAM_NOT_CONNECTED', 'Not connected');
        const r = nu.remote(this._id);
        return { address: r[0], family: r[2] === 6 ? 'IPv6' : 'IPv4', port: r[1] };
    }

    send(msg, offset, length, port, address, callback) {
        // send(msg[, offset, length][, port][, address][, callback])
        let list;
        if (typeof offset === 'number' && typeof length === 'number') {
            const buf = typeof msg === 'string' ? Buffer.from(msg) : msg;
            list = [buf.subarray ? buf.subarray(offset, offset + length) : Buffer.from(buf).subarray(offset, offset + length)];
        } else {
            callback = port;
            address = length;
            port = offset;
            list = Array.isArray(msg) ? msg : [msg];
        }
        if (typeof port === 'function') { callback = port; port = undefined; address = undefined; }
        else if (typeof address === 'function') { callback = address; address = undefined; }
        if (this._connected && port !== undefined) throw codeError('ERR_SOCKET_DGRAM_IS_CONNECTED', 'Already connected');
        if (!this._connected) {
            port = Number(port);
            if (!(port > 0 && port < 65536)) throw codeError('ERR_SOCKET_BAD_PORT', `Port should be > 0 and < 65536. Received ${port}.`, RangeError);
        }
        const parts = list.map((m) => {
            if (typeof m === 'string') return Buffer.from(m);
            if (m instanceof ArrayBuffer) return new Uint8Array(m);
            if (ArrayBuffer.isView(m)) return new Uint8Array(m.buffer, m.byteOffset, m.byteLength);
            throw codeError('ERR_INVALID_ARG_TYPE', 'The "buffer" argument must be of type string or an instance of Buffer, TypedArray, or DataView.', TypeError);
        });
        const data = parts.length === 1 ? parts[0] : Buffer.concat(parts);
        this._whenBound(() => {
            const go = (ip) => {
                const rc = nu.send(this._id, data, this._connected ? null : ip, port);
                const err = rc < 0 ? sysError(rc, 'send', ip, port) : null;
                if (typeof callback === 'function') process.nextTick(callback, err, err ? undefined : data.length);
                else if (err) this.emit('error', err);
            };
            if (this._connected) return go(null);
            this._lookup(address || (this._family === 6 ? '::1' : '127.0.0.1'), (err, ip) => {
                if (err) {
                    if (typeof callback === 'function') callback(err);
                    else this.emit('error', err);
                    return;
                }
                go(ip);
            });
        });
    }

    address() {
        const a = this._id && this._state === kStates.BOUND ? nu.address(this._id) : null;
        if (!a) throw codeError('ERR_SOCKET_DGRAM_NOT_RUNNING', 'Not running');
        return { address: a[0], family: a[2] === 6 ? 'IPv6' : 'IPv4', port: a[1] };
    }

    close(callback) {
        if (typeof callback === 'function') this.once('close', callback);
        if (this._closed) return this;
        this._closed = true;
        if (this._id) nu.close(this._id);
        this._id = 0;
        this._state = kStates.UNBOUND;
        process.nextTick(() => this.emit('close'));
        return this;
    }
    [Symbol.asyncDispose]() { return new Promise((resolve) => this.close(resolve)); }

    _option(name, value, syscall) {
        if (!this._id) throw codeError('ERR_SOCKET_DGRAM_NOT_RUNNING', 'Not running');
        const rc = nu.option(this._id, name, value);
        if (rc < 0) throw sysError(rc, syscall);
    }
    setBroadcast(on) { this._option('broadcast', Boolean(on), 'setBroadcast'); }
    setTTL(ttl) { this._option('ttl', ttl, 'setTTL'); return ttl; }
    setMulticastTTL(ttl) { this._option('multicastTtl', ttl, 'setMulticastTTL'); return ttl; }
    setMulticastLoopback(on) { this._option('multicastLoopback', Boolean(on), 'setMulticastLoopback'); return on; }
    setMulticastInterface(address) { this._option('multicastInterface', String(address), 'setMulticastInterface'); }
    addMembership(group, iface) { this._option('addMembership', `${group}|${iface || ''}`, 'addMembership'); }
    dropMembership(group, iface) { this._option('dropMembership', `${group}|${iface || ''}`, 'dropMembership'); }
    addSourceSpecificMembership() { throw codeError('ERR_METHOD_NOT_IMPLEMENTED', 'addSourceSpecificMembership is not implemented'); }
    dropSourceSpecificMembership() { throw codeError('ERR_METHOD_NOT_IMPLEMENTED', 'dropSourceSpecificMembership is not implemented'); }
    setRecvBufferSize(n) { this._option('recvBufferSize', n, 'uv_recv_buffer_size'); }
    setSendBufferSize(n) { this._option('sendBufferSize', n, 'uv_send_buffer_size'); }
    getRecvBufferSize() { return this._id ? nu.size(this._id, 'recv') : 0; }
    getSendBufferSize() { return this._id ? nu.size(this._id, 'send') : 0; }
    getSendQueueSize() { return 0; }
    getSendQueueCount() { return 0; }
    ref() { this._refed = true; if (this._id) nu.ref(this._id, true); return this; }
    unref() { this._refed = false; if (this._id) nu.ref(this._id, false); return this; }
}

function createSocket(type, listener) { return new Socket(type, listener); }

native.kinds.callable(Socket);  // `Socket.call(this)` and `Socket()`, as in Node

module.exports = { createSocket, Socket };
