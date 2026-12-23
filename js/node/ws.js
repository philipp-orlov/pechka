// The package ws, answered from inside as Bun does: WebSocket (a client, and a server's side of a connection) and
// WebSocketServer, with the WebSocket protocol written here over node:net, node:tls and node:http's 'upgrade'. No
// compression of messages (permessage-deflate is not offered).
'use strict';
const EventEmitter = require('node/events');

const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
const kStates = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
const kGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const kCloseTimeout = 30000;
const kEmpty = Buffer.alloc(0);

function acceptOf(key) { return require('node/crypto').createHash('sha1').update(key + kGuid).digest('base64'); }

/// One frame: the header and the payload (masked by a client).
function frame(opcode, payload, masked) {
    const n = payload.length;
    const head = n < 126 ? 2 : n < 65536 ? 4 : 10;
    const out = Buffer.allocUnsafe(head + (masked ? 4 : 0) + n);
    out[0] = 0x80 | opcode;
    if (n < 126) out[1] = n;
    else if (n < 65536) { out[1] = 126; out.writeUInt16BE(n, 2); }
    else { out[1] = 127; out.writeUInt32BE(Math.floor(n / 4294967296), 2); out.writeUInt32BE(n >>> 0, 6); }
    if (!masked) {
        payload.copy(out, head);
        return out;
    }
    out[1] |= 0x80;
    const mask = require('node/crypto').randomBytes(4);
    mask.copy(out, head);
    for (let i = 0; i < n; i++) out[head + 4 + i] = payload[i] ^ mask[i & 3];
    return out;
}

function toBuffer(data) {
    if (Buffer.isBuffer(data)) return data;
    if (typeof data === 'string') return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (data === undefined || data === null) return kEmpty;
    return Buffer.from(String(data));
}

// The events of addEventListener and the on* properties.
class Event {
    constructor(type, target) { this.type = type; this.target = target; }
}
class MessageEvent extends Event {
    constructor(target, data) { super('message', target); this.data = data; }
}
class CloseEvent extends Event {
    constructor(target, code, reason, wasClean) { super('close', target); this.code = code; this.reason = reason; this.wasClean = wasClean; }
}
class ErrorEvent extends Event {
    constructor(target, error) { super('error', target); this.error = error; this.message = error.message; }
}

class WebSocket extends EventEmitter {
    constructor(address, protocols, options) {
        super();
        if (address !== null && protocols !== undefined && !Array.isArray(protocols) && (protocols === null || typeof protocols === 'object')) { options = protocols; protocols = []; }
        this._maxPayload = options && options.maxPayload !== undefined ? options.maxPayload : 100 * 1024 * 1024;
        this._binaryType = 'nodebuffer';
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._broken = false;     // a bad frame came: what follows it is dropped
        this._closeMessage = kEmpty;
        this._closeTimer = null;
        this._extensions = {};
        this._paused = false;
        this._protocol = '';
        this._readyState = CONNECTING;
        this._socket = null;
        this._pending = kEmpty;   // bytes of a frame not complete yet
        this._fragments = null;   // the payloads of a message that comes in several frames
        this._fragmentsBinary = false;
        this._fragmentBytes = 0;
        if (address === null) {
            this._isServer = true;
            return;
        }
        this._isServer = false;
        if (protocols === undefined) protocols = [];
        else if (!Array.isArray(protocols)) protocols = [protocols];
        connect(this, address, protocols, options || {});
    }

    get binaryType() { return this._binaryType; }
    set binaryType(type) { if (['nodebuffer', 'arraybuffer', 'fragments', 'blob'].includes(type)) this._binaryType = type; }
    get bufferedAmount() { return this._socket && this._readyState !== CONNECTING ? this._socket.writableLength : 0; }
    get extensions() { return Object.keys(this._extensions).join(); }
    get isPaused() { return this._paused; }
    get protocol() { return this._protocol; }
    get readyState() { return this._readyState; }
    get url() { return this._url; }

    /// The connection is made: frames come from `socket`, after `head` (bytes that came with the handshake).
    setSocket(socket, head) {
        this._socket = socket;
        this._readyState = OPEN;
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('error', (e) => { if (this._readyState !== CLOSED) { this._readyState = CLOSING; this.emit('error', e); } socket.destroy(); });
        socket.on('end', () => { this._readyState = CLOSING; socket.end(); });
        socket.on('close', () => this.emitClose());
        if (head && head.length) this._onData(head);
    }
    emitClose() {
        if (this._readyState === CLOSED) return;
        clearTimeout(this._closeTimer);
        this._readyState = CLOSED;
        this.emit('close', this._closeCode, this._closeMessage);
    }

    _onData(chunk) {
        if (this._broken) return;
        let buf = this._pending.length ? Buffer.concat([this._pending, chunk]) : chunk;
        while (buf.length >= 2) {
            const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
            let n = buf[1] & 0x7f, at = 2;
            if (n === 126) {
                if (buf.length < 4) break;
                n = buf.readUInt16BE(2);
                at = 4;
            } else if (n === 127) {
                if (buf.length < 10) break;
                n = buf.readUInt32BE(2) * 4294967296 + buf.readUInt32BE(6);
                at = 10;
            }
            if ((buf[0] & 0x70) !== 0) return this._fail(1002, 'Invalid WebSocket frame: RSV1 must be clear');
            if (masked !== this._isServer) return this._fail(1002, `Invalid WebSocket frame: MASK must be ${this._isServer ? 'set' : 'clear'}`);
            if (this._maxPayload > 0 && opcode < 8 && (opcode === 0 ? this._fragmentBytes : 0) + n > this._maxPayload)
                return this._fail(1009, 'Max payload size exceeded', 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH');
            const need = at + (masked ? 4 : 0) + n;
            if (buf.length < need) break;
            let payload = buf.subarray(need - n, need);
            if (masked) {
                const mask = buf.subarray(at, at + 4);
                payload = Buffer.from(payload);
                for (let i = 0; i < n; i++) payload[i] ^= mask[i & 3];
            }
            buf = buf.subarray(need);
            this._onFrame(fin, opcode, payload);
            if (this._readyState === CLOSED) return;
        }
        this._pending = buf.length ? Buffer.from(buf) : kEmpty;
    }
    _onFrame(fin, opcode, payload) {
        if (opcode === 8) {
            this._closeFrameReceived = true;
            this._closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            this._closeMessage = payload.length > 2 ? Buffer.from(payload.subarray(2)) : kEmpty;
            if (this._closeFrameSent) this._socket.end();
            else this.close(this._closeCode === 1005 ? undefined : this._closeCode, this._closeMessage);
            return;
        }
        if (opcode === 9) {
            if (this._readyState === OPEN) this.pong(payload, !this._isServer);
            this.emit('ping', payload);
            return;
        }
        if (opcode === 10) return void this.emit('pong', payload);
        if (opcode === 1 || opcode === 2) {
            if (this._fragments) return this._fail(1002, `Invalid WebSocket frame: invalid opcode ${opcode}`);
            this._fragments = [];
            this._fragmentBytes = 0;
            this._fragmentsBinary = opcode === 2;
        } else if (opcode !== 0 || !this._fragments) {
            return this._fail(1002, `Invalid WebSocket frame: invalid opcode ${opcode}`);
        }
        this._fragments.push(payload);
        this._fragmentBytes += payload.length;
        if (!fin) return;
        const parts = this._fragments, binary = this._fragmentsBinary;
        this._fragments = null;
        let data;
        if (binary && this._binaryType === 'fragments') data = parts;
        else {
            data = parts.length === 1 ? Buffer.from(parts[0]) : Buffer.concat(parts);
            if (binary && this._binaryType === 'arraybuffer') data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            else if (binary && this._binaryType === 'blob') data = new Blob([data]);
        }
        this.emit('message', data, binary);
    }
    /// A frame that breaks the protocol: the error, a close frame with its code, and the connection ends.
    _fail(code, message, name = 'WS_ERR_INVALID_FRAME') {
        const e = new RangeError(message);
        e.code = name;
        this._closeCode = code;
        this._broken = true;
        this.emit('error', e);
        if (this._readyState === OPEN) this.close(code);
        else this._socket.destroy();
    }

    _write(opcode, data, mask, cb) {
        const payload = toBuffer(data);
        this._socket.write(frame(opcode, payload, mask === undefined ? !this._isServer : mask), cb);
    }
    /// What a send does when the connection is not open: throws while connecting, else gives the error to `cb`.
    _notOpen(cb) {
        const e = new Error(`WebSocket is not open: readyState ${this._readyState} (${kStates[this._readyState]})`);
        if (this._readyState === CONNECTING) throw e;
        if (cb) process.nextTick(cb, e);
    }
    send(data, options, cb) {
        if (typeof options === 'function') { cb = options; options = {}; }
        if (this._readyState !== OPEN) return this._notOpen(cb);
        if (typeof data === 'number') data = data.toString();
        const binary = options && options.binary !== undefined ? options.binary : typeof data !== 'string';
        this._write(binary ? 2 : 1, data, options && options.mask, cb ? (e) => cb(e || null) : undefined);
    }
    ping(data, mask, cb) {
        if (typeof data === 'function') { cb = data; data = mask = undefined; }
        else if (typeof mask === 'function') { cb = mask; mask = undefined; }
        if (this._readyState !== OPEN) return this._notOpen(cb);
        this._write(9, data, mask, cb);
    }
    pong(data, mask, cb) {
        if (typeof data === 'function') { cb = data; data = mask = undefined; }
        else if (typeof mask === 'function') { cb = mask; mask = undefined; }
        if (this._readyState !== OPEN) return this._notOpen(cb);
        this._write(10, data, mask, cb);
    }
    close(code, data) {
        if (this._readyState === CLOSED) return;
        if (this._readyState === CONNECTING) return this._abort('WebSocket was closed before the connection was established');
        if (this._readyState === CLOSING) {
            if (this._closeFrameSent && this._closeFrameReceived) this._socket.end();
            return;
        }
        this._readyState = CLOSING;
        let payload = kEmpty;
        if (code !== undefined) {
            const reason = toBuffer(data);
            payload = Buffer.allocUnsafe(2 + reason.length);
            payload.writeUInt16BE(code, 0);
            reason.copy(payload, 2);
        }
        this._write(8, payload, undefined, () => {
            this._closeFrameSent = true;
            if (this._closeFrameReceived || this._broken) this._socket.end();
        });
        // The other side answers with its close frame; one that does not is cut off.
        this._closeTimer = setTimeout(() => this._socket.destroy(), kCloseTimeout);
        if (this._closeTimer.unref) this._closeTimer.unref();
    }
    terminate() {
        if (this._readyState === CLOSED) return;
        if (this._readyState === CONNECTING) return this._abort('WebSocket was closed before the connection was established');
        this._readyState = CLOSING;
        this._socket.destroy();
    }
    /// Ends a connection that is not made yet.
    _abort(message) {
        this._readyState = CLOSING;
        const e = new Error(message);
        if (this._socket) this._socket.destroy();
        process.nextTick(() => { this.emit('error', e); this.emitClose(); });
    }
    pause() {
        if (this._readyState === CONNECTING || this._readyState === CLOSED) return;
        this._paused = true;
        this._socket.pause();
    }
    resume() {
        if (this._readyState === CONNECTING || this._readyState === CLOSED) return;
        this._paused = false;
        this._socket.resume();
    }

    // ---- the browser's way: events as objects ----
    addEventListener(type, handler, options = {}) {
        const call = (event) => (typeof handler === 'function' ? handler.call(this, event) : handler.handleEvent(event));
        let wrapper;
        if (type === 'message') wrapper = (data, isBinary) => call(new MessageEvent(this, isBinary ? data : data.toString()));
        else if (type === 'close') wrapper = (code, message) => call(new CloseEvent(this, code, message.toString(), this._closeFrameReceived && this._closeFrameSent));
        else if (type === 'error') wrapper = (error) => call(new ErrorEvent(this, error));
        else if (type === 'open') wrapper = () => call(new Event('open', this));
        else return;
        wrapper._listener = handler;
        wrapper._attribute = Boolean(options._attribute);
        if (options.once) this.once(type, wrapper);
        else this.on(type, wrapper);
    }
    removeEventListener(type, handler) {
        for (const listener of this.rawListeners(type)) {
            const wrapper = listener.listener || listener;  // (a once listener holds the wrapper)
            if (wrapper._listener === handler && !wrapper._attribute) return void this.removeListener(type, listener);
        }
    }
}
for (const type of ['open', 'error', 'close', 'message']) {
    Object.defineProperty(WebSocket.prototype, 'on' + type, {
        enumerable: true, configurable: true,
        get() {
            for (const listener of this.listeners(type)) if (listener._attribute) return listener._listener;
            return null;
        },
        set(handler) {
            for (const listener of this.listeners(type)) if (listener._attribute) { this.removeListener(type, listener); break; }
            if (typeof handler === 'function') this.addEventListener(type, handler, { _attribute: true });
        },
    });
}
for (let i = 0; i < 4; i++) {
    Object.defineProperty(WebSocket, kStates[i], { enumerable: true, value: i });
    Object.defineProperty(WebSocket.prototype, kStates[i], { enumerable: true, value: i });
}

/// The client's handshake: the HTTP request for the upgrade, and the check of the answer.
function connect(ws, address, protocols, options) {
    let url;
    if (address instanceof URL) url = address;
    else { try { url = new URL(address); } catch { throw new SyntaxError(`Invalid URL: ${address}`); } }
    if (url.protocol === 'http:') url.protocol = 'ws:';
    else if (url.protocol === 'https:') url.protocol = 'wss:';
    ws._url = url.href;
    const secure = url.protocol === 'wss:';
    if (url.protocol !== 'ws:' && !secure) throw new SyntaxError('The URL\'s protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"');
    if (url.hash) throw new SyntaxError('The URL contains a fragment identifier');
    const host = url.hostname.replace(/^\[|\]$/g, ''), port = Number(url.port) || (secure ? 443 : 80);
    const key = require('node/crypto').randomBytes(16).toString('base64');
    const lines = [
        `GET ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, 'Upgrade: websocket', 'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13',
    ];
    if (protocols.length) lines.push(`Sec-WebSocket-Protocol: ${protocols.join(',')}`);
    if (url.username || url.password) lines.push('Authorization: Basic ' + Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64'));
    if (options.origin) lines.push(`Origin: ${options.origin}`);
    for (const name of Object.keys(options.headers || {})) lines.push(`${name}: ${options.headers[name]}`);
    const socket = secure
        ? require('node/tls').connect(Object.assign({ servername: host }, options, { host, port }))
        : require('node/net').connect({ host, port });
    ws._socket = socket;
    let head = kEmpty;
    const fail = (e) => {
        socket.removeListener('data', onData);
        socket.destroy();
        if (ws._readyState === CLOSED) return;
        ws._readyState = CLOSING;
        ws.emit('error', e);
        ws.emitClose();
    };
    const onData = (chunk) => {
        head = head.length ? Buffer.concat([head, chunk]) : chunk;
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        socket.removeListener('data', onData);
        socket.removeListener('error', fail);
        socket.removeListener('close', onClose);
        const text = head.toString('latin1', 0, end).split('\r\n');
        const status = Number(text[0].split(' ')[1]);
        const headers = {};
        for (const line of text.slice(1)) {
            const colon = line.indexOf(':');
            if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
        ws.emit('upgrade', { statusCode: status, statusMessage: text[0].split(' ').slice(2).join(' '), headers, socket });
        if (ws._readyState !== CONNECTING) return;
        if (status !== 101) return fail(new Error(`Unexpected server response: ${status}`));
        if (String(headers.upgrade).toLowerCase() !== 'websocket') return fail(new Error('Invalid Upgrade header'));
        if (headers['sec-websocket-accept'] !== acceptOf(key)) return fail(new Error('Invalid Sec-WebSocket-Accept header'));
        const protocol = headers['sec-websocket-protocol'];
        if (protocol !== undefined) {
            if (!protocols.length) return fail(new Error('Server sent a subprotocol but none was requested'));
            if (!protocols.includes(protocol)) return fail(new Error('Server sent an invalid subprotocol'));
            ws._protocol = protocol;
        } else if (protocols.length) {
            return fail(new Error('Server sent no subprotocol'));
        }
        ws.setSocket(socket, head.subarray(end + 4));
        ws.emit('open');
    };
    const onClose = () => fail(new Error('socket hang up'));
    socket.on('data', onData);
    socket.on('error', fail);
    socket.on('close', onClose);
    socket.write(lines.join('\r\n') + '\r\n\r\n');
}

class WebSocketServer extends EventEmitter {
    constructor(options, callback) {
        super();
        options = Object.assign({
            allowSynchronousEvents: true, autoPong: true, maxPayload: 100 * 1024 * 1024, skipUTF8Validation: false, perMessageDeflate: false,
            handleProtocols: null, clientTracking: true, closeTimeout: kCloseTimeout, verifyClient: null, noServer: false, backlog: null,
            server: null, host: null, path: null, port: null, WebSocket,
        }, options);
        if ((options.port == null && !options.server && !options.noServer) || (options.port != null && (options.server || options.noServer)) || (options.server && options.noServer))
            throw new TypeError('One and only one of the "port", "server", or "noServer" options must be specified');
        this.options = options;
        this._state = 0;  // running, closing, closed
        if (options.port != null) {
            const http = require('node/http');
            this._server = http.createServer((req, res) => {
                const body = http.STATUS_CODES[426];
                res.writeHead(426, { 'Content-Length': body.length, 'Content-Type': 'text/plain' });
                res.end(body);
            });
            this._server.listen(options.port, options.host, options.backlog, callback);
        } else if (options.server) {
            this._server = options.server;
        }
        if (this._server) {
            const handlers = {
                listening: () => this.emit('listening'),
                error: (e) => this.emit('error', e),
                upgrade: (req, socket, head) => this.handleUpgrade(req, socket, head, (ws) => this.emit('connection', ws, req)),
            };
            for (const name of Object.keys(handlers)) this._server.on(name, handlers[name]);
            this._removeListeners = () => { for (const name of Object.keys(handlers)) this._server.removeListener(name, handlers[name]); };
        }
        if (options.clientTracking) this.clients = new Set();
    }
    address() {
        if (this.options.noServer) throw new Error('The server is operating in "noServer" mode');
        return this._server ? this._server.address() : null;
    }
    close(cb) {
        if (this._state === 2) {
            if (cb) this.once('close', () => cb(new Error('The server is not running')));
            process.nextTick(() => this.emit('close'));
            return;
        }
        if (cb) this.once('close', cb);
        if (this._state === 1) return;
        this._state = 1;
        const closed = () => { this._state = 2; this.emit('close'); };
        if (this.options.noServer || this.options.server) {
            if (this._server) { this._removeListeners(); this._removeListeners = this._server = null; }
            // (The connections that are open end by themselves; then 'close'.)
            if (!this.clients || this.clients.size === 0) process.nextTick(closed);
            else this._shouldEmitClose = true;
            return;
        }
        const server = this._server;
        this._removeListeners();
        this._removeListeners = this._server = null;
        server.close(closed);
    }
    shouldHandle(req) {
        if (!this.options.path) return true;
        const query = req.url.indexOf('?');
        return (query < 0 ? req.url : req.url.slice(0, query)) === this.options.path;
    }
    handleUpgrade(req, socket, head, cb) {
        socket.on('error', () => socket.destroy());
        const key = req.headers['sec-websocket-key'];
        const version = Number(req.headers['sec-websocket-version']);
        const refuse = (code, message, headers) => {
            if (this.listenerCount('wsClientError')) {
                const e = new Error(message);
                e.code = 'WS_ERR_INVALID_UPGRADE';
                return this.emit('wsClientError', e, socket, req);
            }
            abortHandshake(socket, code, message, headers);
        };
        if (req.method !== 'GET') return refuse(405, 'Invalid HTTP method', { Allow: 'GET' });
        if (String(req.headers.upgrade).toLowerCase() !== 'websocket') return refuse(400, 'Invalid Upgrade header');
        if (typeof key !== 'string' || !/^[+/0-9A-Za-z]{22}==$/.test(key)) return refuse(400, 'Missing or invalid Sec-WebSocket-Key header');
        if (version !== 8 && version !== 13) return refuse(426, 'Missing or invalid Sec-WebSocket-Version header', { 'Sec-WebSocket-Version': '13, 8' });
        if (!this.shouldHandle(req)) return abortHandshake(socket, 400);
        const offered = req.headers['sec-websocket-protocol'];
        const protocols = new Set(offered === undefined ? [] : offered.split(',').map((p) => p.trim()));
        const verify = this.options.verifyClient;
        if (!verify) return this.completeUpgrade({}, key, protocols, req, socket, head, cb);
        const info = { origin: req.headers[version === 8 ? 'sec-websocket-origin' : 'origin'], secure: Boolean(req.socket && req.socket.encrypted), req };
        if (verify.length === 2) {
            verify(info, (verified, code, message, headers) => {
                if (!verified) return abortHandshake(socket, code || 401, message, headers);
                this.completeUpgrade({}, key, protocols, req, socket, head, cb);
            });
        } else if (!verify(info)) {
            abortHandshake(socket, 401);
        } else {
            this.completeUpgrade({}, key, protocols, req, socket, head, cb);
        }
    }
    completeUpgrade(extensions, key, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable) return socket.destroy();
        if (this._state > 0) return abortHandshake(socket, 503);
        const headers = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptOf(key)}`];
        const ws = new this.options.WebSocket(null, undefined, this.options);
        if (protocols.size) {
            const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
            if (protocol) {
                headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
                ws._protocol = protocol;
            }
        }
        this.emit('headers', headers, req);
        socket.write(headers.concat('\r\n').join('\r\n'));
        ws.setSocket(socket, head);
        if (this.clients) {
            this.clients.add(ws);
            ws.on('close', () => {
                this.clients.delete(ws);
                if (this._shouldEmitClose && !this.clients.size) process.nextTick(() => { this._state = 2; this.emit('close'); });
            });
        }
        cb(ws, req);
    }
}

function abortHandshake(socket, code, message, headers) {
    message = message || require('node/http').STATUS_CODES[code];
    headers = Object.assign({ Connection: 'close', 'Content-Type': 'text/html', 'Content-Length': Buffer.byteLength(message) }, headers);
    socket.end(`HTTP/1.1 ${code} ${require('node/http').STATUS_CODES[code]}\r\n` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join('\r\n') + '\r\n\r\n' + message);
}

/// A Duplex stream over a WebSocket: what is written is sent, each message is a chunk.
function createWebSocketStream(ws, options) {
    const { Duplex } = require('node/stream');
    let terminateOnDestroy = true;
    const duplex = new Duplex(Object.assign({}, options, { autoDestroy: false, emitClose: false, objectMode: false, writableObjectMode: false }));
    ws.on('message', (message, isBinary) => {
        const data = !isBinary && duplex._readableState.objectMode ? message.toString() : message;
        if (!duplex.push(data)) ws.pause();
    });
    ws.once('error', (e) => {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(e);
    });
    ws.once('close', () => { if (!duplex.destroyed) duplex.push(null); });
    duplex._destroy = function (err, callback) {
        if (ws.readyState === CLOSED) {
            callback(err);
            process.nextTick(() => duplex.emit('close'));
            return;
        }
        let called = false;
        ws.once('error', (e) => { called = true; callback(e); });
        ws.once('close', () => {
            if (!called) callback(err);
            process.nextTick(() => duplex.emit('close'));
        });
        if (terminateOnDestroy) ws.terminate();
    };
    duplex._final = function (callback) {
        if (ws.readyState === CONNECTING) return void ws.once('open', () => duplex._final(callback));
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
            callback();
            if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
            ws._socket.once('finish', () => callback());
            ws.close();
        }
    };
    duplex._read = function () { if (ws.isPaused) ws.resume(); };
    duplex._write = function (chunk, encoding, callback) {
        if (ws.readyState === CONNECTING) return void ws.once('open', () => duplex._write(chunk, encoding, callback));
        ws.send(chunk, callback);
    };
    duplex.on('end', () => { if (!duplex.destroyed && duplex._writableState.finished) duplex.destroy(); });
    duplex.on('error', () => { if (duplex.listenerCount('error') === 0) duplex.on('error', () => {}); });
    return duplex;
}

class Receiver { constructor() { throw new Error('Not supported yet in pechka'); } }
class Sender { constructor() { throw new Error('Not supported yet in pechka'); } }

WebSocket.createWebSocketStream = createWebSocketStream;
WebSocket.extension = { format() { return ''; }, parse() { return {}; } };
WebSocket.Receiver = Receiver;
WebSocket.Sender = Sender;
WebSocket.Server = WebSocketServer;
WebSocket.subprotocol = { parse: (header) => new Set(header.split(',').map((p) => p.trim())) };
WebSocket.WebSocket = WebSocket;
WebSocket.WebSocketServer = WebSocketServer;

module.exports = WebSocket;
