// WebSocket (the HTML standard's client, match-bun.md T4-07) on libhttp's http::Client: the handshake and the frames
// run on the loop. Bun's extension: new WebSocket(url, { protocols, headers, tls: { rejectUnauthorized, ca, cert, key, ... } }).
'use strict';

const { Event, EventTarget, DOMException, asInterface } = require('web/events');
const { toArrayBuffer, blobOwning } = require('web/fetch_types');
const nclient = native.client;

const text = (v) => (v === undefined ? '' : `${v}`);
class MessageEvent extends Event {
    #origin = ''; #lastEventId = ''; #source = null; #data = null; #ports = null;
    constructor(type, init = undefined) {
        if (arguments.length === 0) super(); else super(type, init);
        if (init === undefined || init === null) return;
        if (init.data !== undefined) this.#data = init.data;
        this.#origin = text(init.origin);
        this.#lastEventId = text(init.lastEventId);
        if (init.source !== undefined) this.#source = init.source;
        if (init.ports !== undefined) this.#ports = init.ports;
    }
    get origin() { return this.#origin; }
    get lastEventId() { return this.#lastEventId; }
    get source() { return this.#source; }
    get data() { return this.#data; }
    get ports() { return this.#ports ??= []; }
    initMessageEvent(type, bubbles, cancelable, data = null, origin = '', lastEventId = '', source = null, ports = null) {
        if (this.eventPhase !== 0) return;
        this.initEvent(type, bubbles, cancelable);
        this.#data = data;
        this.#origin = `${origin}`;
        this.#lastEventId = `${lastEventId}`;
        this.#source = source;
        this.#ports = ports;
    }
}
class CloseEvent extends Event {
    #wasClean = false; #code = 0; #reason = '';
    constructor(type, init = undefined) {
        if (arguments.length === 0) super(); else super(type, init);
        if (init === undefined || init === null) return;
        this.#wasClean = Boolean(init.wasClean);
        this.#code = init.code & 0xffff;
        this.#reason = text(init.reason);
    }
    get wasClean() { return this.#wasClean; }
    get code() { return this.#code; }
    get reason() { return this.#reason; }
}
class ErrorEvent extends Event {
    #message = ''; #filename = ''; #lineno = 0; #colno = 0; #error = null;
    constructor(type, init = undefined) {
        if (arguments.length === 0) super(); else super(type, init);
        if (init === undefined || init === null) return;
        this.#message = text(init.message);
        this.#filename = text(init.filename);
        this.#lineno = init.lineno >>> 0;
        this.#colno = init.colno >>> 0;
        if (init.error !== undefined) this.#error = init.error;
    }
    get message() { return this.#message; }
    get filename() { return this.#filename; }
    get lineno() { return this.#lineno; }
    get colno() { return this.#colno; }
    get error() { return this.#error; }
}
for (const C of [MessageEvent, CloseEvent, ErrorEvent]) asInterface(C);

const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
const handlerNames = ['open', 'message', 'close', 'error'];

/// What a ping or pong carries, as bytes: at most 125.
function controlPayload(name, data) {
    let bytes;
    if (data === undefined || data === null) bytes = new Uint8Array(0);
    else if (typeof data === 'string') bytes = native.text.encodeUtf8(data);
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else if (typeof data._bytes === 'function') bytes = data._bytes();  // a Blob
    else throw new Error(`${name} expects a string, Blob, or BufferSource`);
    if (bytes.length > 125) throw new RangeError(`The data size must not be greater than 125 bytes. Received ${bytes.length} bytes.`);
    return bytes;
}

class WebSocket extends EventTarget {
    constructor(url, protocolsOrOptions) {
        super();
        if (arguments.length === 0) throw new TypeError("Failed to construct 'WebSocket': 1 argument required, but only 0 present.");
        let u;
        try { u = new URL(String(url)); } catch { throw new DOMException(`Failed to construct 'WebSocket': The URL '${url}' is invalid.`, 'SyntaxError'); }
        if (u.protocol === 'http:') u.protocol = 'ws:';
        else if (u.protocol === 'https:') u.protocol = 'wss:';
        if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
            throw new DOMException(`Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '${u.protocol}' is not allowed.`, 'SyntaxError');
        }
        if (u.hash) throw new DOMException("Failed to construct 'WebSocket': The URL contains a fragment identifier.", 'SyntaxError');
        let options = {};
        let protocols = protocolsOrOptions;
        if (protocols && typeof protocols === 'object' && !Array.isArray(protocols)) {
            options = protocols;
            protocols = options.protocols === undefined ? options.protocol : options.protocols;
        }
        protocols = protocols === undefined ? [] : Array.isArray(protocols) ? protocols.map(String) : [String(protocols)];
        if (new Set(protocols).size !== protocols.length) throw new DOMException("Failed to construct 'WebSocket': The subprotocol is duplicated.", 'SyntaxError');
        this._url = u.href;
        this._readyState = CONNECTING;
        this._protocol = '';
        this._extensions = '';
        this._binaryType = 'blob';
        this._handlers = {};
        const headers = [];
        if (options.headers) for (const [k, v] of new Headers(options.headers)) headers.push(k, v);
        if (protocols.length) headers.push('Sec-WebSocket-Protocol', protocols.join(', '));
        const tls = u.protocol === 'wss:';
        let host = u.hostname;
        if (host.startsWith('[')) host = host.slice(1, -1);
        const insecure = tls && ((options.tls && options.tls.rejectUnauthorized === false) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0');
        const session = tls ? require('internal/tls_options').poolFor(options.tls, undefined, insecure) : undefined;
        this._id = nclient.webSocket(
            { session, host, port: u.port ? Number(u.port) : tls ? 443 : 80, tls, insecure, target: (u.pathname || '/') + u.search, headers },
            (flat) => this._onOpen(flat),
            (data) => this._onMessage(data),
            (code, reason) => this._onClose(code, reason),
            (code, message) => this._onError(message),
            (data, pong) => this.dispatchEvent(new MessageEvent(pong ? 'pong' : 'ping', { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength) })));
    }

    get url() { return this._url; }
    get readyState() { return this._readyState; }
    get protocol() { return this._protocol; }
    get extensions() { return this._extensions; }
    get bufferedAmount() { return this._readyState === OPEN || this._readyState === CLOSING ? nclient.wsBuffered(this._id) : 0; }
    get binaryType() { return this._binaryType; }
    set binaryType(v) { if (['blob', 'arraybuffer', 'nodebuffer', 'uint8array'].includes(v)) this._binaryType = v; }

    send(data) {
        if (this._readyState === CONNECTING) throw new DOMException("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", 'InvalidStateError');
        if (this._readyState !== OPEN) return;
        if (typeof data === 'string') { nclient.wsSend(this._id, data); return; }
        if (data instanceof ArrayBuffer) { nclient.wsSend(this._id, new Uint8Array(data)); return; }
        if (ArrayBuffer.isView(data)) { nclient.wsSend(this._id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); return; }
        if (typeof Blob === 'function' && data instanceof Blob) {
            data.arrayBuffer().then((b) => { if (this._readyState === OPEN) nclient.wsSend(this._id, new Uint8Array(b)); });
            return;
        }
        nclient.wsSend(this._id, String(data));
    }

    close(code, reason) {
        if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
            throw new DOMException(`Failed to execute 'close' on 'WebSocket': The code must be either 1000, or between 3000 and 4999. ${code} is neither.`, 'InvalidAccessError');
        }
        if (reason !== undefined && Buffer.byteLength(String(reason)) > 123) {
            throw new DOMException("Failed to execute 'close' on 'WebSocket': The message must not be greater than 123 bytes.", 'SyntaxError');
        }
        if (this._readyState === CLOSING || this._readyState === CLOSED) return;
        const connecting = this._readyState === CONNECTING;
        this._readyState = CLOSING;
        this._closeStarted = true;
        nclient.wsClose(this._id, code === undefined ? 1005 : code, reason === undefined ? '' : String(reason));
        if (connecting) this._failed = 'WebSocket was closed before the connection was established';
    }

    /// At once, with no closing handshake: code 1006.
    terminate() {
        if (this._readyState === CONNECTING) this.close();
        if (this._readyState === CLOSED) return;
        this._readyState = CLOSING;
        nclient.wsTerminate(this._id);
    }
    ping(data) { this._control(2, 'ping', data); }
    pong(data) { this._control(3, 'pong', data); }
    _control(what, name, data) {
        const bytes = controlPayload(name, data);
        if (this._readyState === CONNECTING) throw new DOMException(`Failed to execute '${name}' on 'WebSocket': Still in CONNECTING state.`, 'InvalidStateError');
        if (this._readyState === OPEN) nclient.wsControl(this._id, what, bytes);
    }
    /// No message arrives until resume(), and the peer is held back. True when the socket is open.
    pause() {
        if (this._readyState !== OPEN) return false;
        this._paused = true;
        return nclient.wsControl(this._id, 0);
    }
    resume() {
        if (this._readyState !== OPEN) return false;
        this._paused = false;
        return nclient.wsControl(this._id, 1);
    }
    get isPaused() { return this._readyState === OPEN && this._paused === true; }

    _onOpen(flat) {
        for (let i = 0; i < flat.length; i += 2) {
            const k = flat[i].toLowerCase();
            if (k === 'sec-websocket-protocol') this._protocol = flat[i + 1];
            else if (k === 'sec-websocket-extensions') this._extensions = flat[i + 1];
        }
        if (this._readyState === CONNECTING) this._readyState = OPEN;
        this.dispatchEvent(new Event('open'));
    }
    _onMessage(data) {
        if (typeof data !== 'string') {
            const t = this._binaryType;
            data = t === 'arraybuffer' ? toArrayBuffer(data)  // (its bytes were made for this message)
                : t === 'nodebuffer' ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
                : t === 'uint8array' ? data : blobOwning(data);
        }
        if (this._origin === undefined) this._origin = new URL(this._url).origin;  // once, not for every message
        this.dispatchEvent(new MessageEvent('message', { data, origin: this._origin }));
    }
    _onClose(code, reason) {
        this._readyState = CLOSED;
        // As Bun 1.4: clean when a close frame came, whichever side started.
        this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean: code !== 1006 }));
    }
    _onError(message) {
        // The connection failed: an error, then a close (Bun's words and codes).
        this._readyState = CLOSED;
        const handshake = /^Expected 101 status code/.test(message);
        const got = /got (\d+)$/.exec(message);
        // (Its own check refused the certificate, or TLS did: Bun's words for both.)
        const refused = /^checkServerIdentity \d+$/.test(message) ? require('internal/tls_options').refusalOf(message) && 'hostname mismatch'
            : (/^(?:certificate verify failed|TLS handshake failed): (.*)$/.exec(message) || [])[1];
        const reason = this._failed ? this._failed : refused ? `TLS handshake failed: ${/mismatch$/.test(refused)
            ? "Hostname/IP does not match certificate's altnames" : refused.replace('self-signed', 'self signed')}` : handshake ? `Expected 101 status code${got ? ': ' + got[1] : ''}` : 'Failed to connect';
        this.dispatchEvent(new ErrorEvent('error', { message: `WebSocket connection to '${this._url}' failed: ${reason}` }));
        this.dispatchEvent(new CloseEvent('close', { code: 1006, reason, wasClean: false }));
    }
}
for (const [name, value] of Object.entries({ CONNECTING, OPEN, CLOSING, CLOSED })) {
    Object.defineProperty(WebSocket, name, { value, enumerable: true });
    Object.defineProperty(WebSocket.prototype, name, { value, enumerable: true });
}
// onopen, onmessage, onclose, onerror: one listener each, replaced on assignment.
for (const name of handlerNames) {
    Object.defineProperty(WebSocket.prototype, 'on' + name, {
        get() { return this._handlers[name] ? this._handlers[name].fn : null; },
        set(fn) {
            const old = this._handlers[name];
            if (old) this.removeEventListener(name, old.listener);
            if (typeof fn !== 'function') { this._handlers[name] = null; return; }
            const listener = (e) => fn.call(this, e);
            this._handlers[name] = { fn, listener };
            this.addEventListener(name, listener);
        },
        configurable: true,
        enumerable: true,
    });
}

module.exports = { controlPayload, WebSocket, MessageEvent, CloseEvent, ErrorEvent };
