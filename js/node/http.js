// node:http (match-bun.md T5-11): the server's messages, with the server itself in internal/http_server, and the client on
// the same natives as fetch (libhttp's client).
'use strict';

const asyncContext = require('internal/async_context');
const adopt = require('internal/adopt');
const { makeError } = require('internal/errors');
const diagnostics = require('internal/diagnostics');

const EventEmitter = require('node/events');
const { Readable, Writable } = require('node/stream');
const { serverOn, headersObject } = require('internal/http_server');
const nclient = native.client;

const STATUS_CODES = {
    100: 'Continue', 101: 'Switching Protocols', 102: 'Processing', 103: 'Early Hints', 200: 'OK', 201: 'Created', 202: 'Accepted',
    203: 'Non-Authoritative Information', 204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status',
    208: 'Already Reported', 226: 'IM Used', 300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
    304: 'Not Modified', 305: 'Use Proxy', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request',
    401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
    406: 'Not Acceptable', 407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict', 410: 'Gone',
    411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large', 414: 'URI Too Long', 415: 'Unsupported Media Type',
    416: 'Range Not Satisfiable', 417: 'Expectation Failed', 418: "I'm a Teapot", 421: 'Misdirected Request',
    422: 'Unprocessable Entity', 423: 'Locked', 424: 'Failed Dependency', 425: 'Too Early', 426: 'Upgrade Required',
    428: 'Precondition Required', 429: 'Too Many Requests', 431: 'Request Header Fields Too Large',
    451: 'Unavailable For Legal Reasons', 500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway',
    503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported', 506: 'Variant Also Negotiates',
    507: 'Insufficient Storage', 508: 'Loop Detected', 509: 'Bandwidth Limit Exceeded', 510: 'Not Extended',
    511: 'Network Authentication Required',
};
const METHODS = ['ACL', 'BIND', 'CHECKOUT', 'CONNECT', 'COPY', 'DELETE', 'GET', 'HEAD', 'LINK', 'LOCK', 'M-SEARCH', 'MERGE',
    'MKACTIVITY', 'MKCALENDAR', 'MKCOL', 'MOVE', 'NOTIFY', 'OPTIONS', 'PATCH', 'POST', 'PROPFIND', 'PROPPATCH', 'PURGE', 'PUT',
    'QUERY', 'REBIND', 'REPORT', 'SEARCH', 'SOURCE', 'SUBSCRIBE', 'TRACE', 'UNBIND', 'UNLINK', 'UNLOCK', 'UNSUBSCRIBE'];

/// The stream's state of a message, made when it is first read: most requests and responses never need one.
/// make(message) gives the state; it is called with `_lazy` false.
function lazyState(proto, name, make) {
    const own = (message, value) => Object.defineProperty(message, name, { value, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(proto, name, {
        configurable: true,
        get() {
            // (An object that inherits from a message has the message's state.)
            let message = this;
            while (message !== null && !Object.hasOwn(message, '_lazy')) message = Object.getPrototypeOf(message);
            if (message === null || !message._lazy) return undefined;
            message._lazy = false;
            return make(message, (state) => { own(message, state); return state; });
        },
        set(value) { own(this, value); },
    });
}

// ---- IncomingMessage ----
// The body of a server's request goes a short way, with no stream's state, while the program only listens to it or
// iterates it: `_short` says how far it is. Whatever else it asks makes the state (lazyState below), which takes over.
const kIdle = 1;       // nobody reads: the chunks are kept
const kStarting = 2;   // a 'data' listener or resume(): the flow starts with the next tick
const kFlowing = 3;
const kIterated = 4;   // `for await` takes the chunks
const kEnded = 5;      // 'end' is out, 'close' comes
const { tick, emit0, emit1, streamIteration } = internal;
const kKeep = 65536;   // bytes kept before the connection is held back
const kTaken = 1, kNoBody = 2;  // of `_early`: an iteration has the body that came with the head; there is none

function takeKept(req) {
    const chunk = req._kept.shift();
    req._keptSize -= chunk.length;
    if (req._kept.length === 0) req._kept = null;
    return chunk;
}
/// The flow of a request's body.
function flowShort(req) {
    if (req._short !== kStarting) return;
    req._short = kFlowing;
    req._flows = true;
    emit0(req, 'resume');
    while (req._short === kFlowing && req._kept !== null) {
        emit1(req, 'data', takeKept(req));
    }
    if (req._short !== kFlowing) return;
    if (req.complete) endShort(req);
    else req._read();
}
function endShort(req) {
    if (req._short !== kFlowing && req._short !== kIterated) return;
    req._short = kEnded;
    emit0(req, 'end');
    tick(closeShort, req);
}
function closeShort(req) {
    const reader = req._reader;
    req._reader = null;
    if (req._lazy) {
        req._short = 0;
        req._over = true;
    } else {
        req._readableState.closeEmitted = true;
    }
    emit0(req, 'close');
    if (reader !== null) streamIteration.ends(reader);
    // These come no more. What they hold is most often the response, which holds the request: a cycle for the collector.
    const { data, end, close } = req._events;
    if (req._eventsCount === (data !== undefined) + (end !== undefined) + (close !== undefined)) {
        req._events = undefined;
        req._eventsCount = 0;
    }
}

class IncomingMessage extends Readable {
    constructor(socket) {
        super(internal.lazyStream);
        this._lazy = true;
        this.socket = socket;
        this.connection = socket;
        this.httpVersionMajor = 1;
        this.httpVersionMinor = 1;
        this.httpVersion = '1.1';
        this.complete = false;
        this._lines = '';  // the headers as text: name, value, name, ... a line each
        this.aborted = false;
        this.upgrade = false;
        this.joinDuplicateHeaders = false;
        this.url = '';
        this.method = null;
        this.statusCode = null;
        this.statusMessage = null;
    }
    get rawHeaders() { return (this._rawHeaders ??= this._lines === '' ? [] : this._lines.split('\n')); }
    set rawHeaders(value) { this._rawHeaders = value; }
    get headers() { return (this._headers ??= this._lines === '' && this._rawHeaders === null ? {} : headersObject(this.rawHeaders)); }
    set headers(value) { this._headers = value; }
    get rawTrailers() { return (this._rawTrailers ??= []); }
    set rawTrailers(value) { this._rawTrailers = value; }
    get trailers() { return (this._trailers ??= {}); }
    set trailers(value) { this._trailers = value; }
    on(name, listener) {
        if (this._short === 0 || name === 'readable') return super.on(name, listener);
        EventEmitter.prototype.on.call(this, name, listener);
        if (name === 'data') this._startFlow();
        return this;
    }
    addListener(name, listener) { return this.on(name, listener); }
    resume() {
        if (this._short === 0 || this._short === kIterated) return super.resume();
        this._startFlow();
        return this;
    }
    _startFlow() {
        if (this._short === kIterated) void this._readableState;
        else if (this._short === kIdle) {
            this._short = kStarting;
            tick(flowShort, this);
        }
    }
    push(chunk, encoding) {
        if (this._short === 0 || chunk === null || !(chunk instanceof Uint8Array)) return super.push(chunk, encoding);
        if (this._short === kFlowing) {
            emit1(this, 'data', chunk);
            return true;
        }
        (this._kept ??= []).push(chunk);
        this._keptSize += chunk.length;
        if (this._reader !== null) streamIteration.wake(this._reader);
        return this._keptSize < kKeep;
    }
    /// The body is all there (the server's connection says so).
    _bodyEnds() {
        this.complete = true;
        if (!this._lazy) this.push(null);  // (else when its state is made)
        else if (this._short === kFlowing) tick(endShort, this);
        else if (this._reader !== null) streamIteration.wake(this._reader);
    }
    // What an iteration asks (node:stream's Iteration).
    _startShort(it) {
        if (this._short !== kIdle) return false;
        this._short = kIterated;
        this._flows = false;
        this._reader = it;
        return true;
    }
    _takeShort() {
        if (this._kept !== null) return takeKept(this);
        const early = this._early;
        if (early !== null && early !== kTaken && early !== kNoBody) {
            this._early = kTaken;
            return early;
        }
        if (this._short === kIterated) {
            if (!this.complete && (early !== kNoBody || this._eventsCount > 0)) this._read();
            else if (this._eventsCount > 0) endShort(this);
            else {
                // Nobody hears of the end.
                this._short = 0;
                this._over = true;
                this._reader.error = null;
                this._reader = null;
            }
        }
        return null;
    }
    _leaveShort() {
        this._reader = null;
        if (this._short === kIterated) this._short = kIdle;
    }
    _read() { if (this.socket && !this.complete && this.socket.isPaused && this.socket.isPaused()) this.socket.resume(); }
    _destroy(err, cb) {
        if (!this.readableEnded || !this.complete) {
            this.aborted = true;
            this.emit('aborted');
            if (!this.complete && this.socket && !this.socket.destroyed) this.socket.destroy();
        }
        // As Node: an error only for a program that listens for it.
        process.nextTick(cb, this.listenerCount('error') > 0 ? err : null);
    }
    setTimeout(ms, cb) { this.socket.setTimeout(ms); if (cb) this.once('timeout', cb); return this; }
    get trailersDistinct() {
        const out = Object.create(null);
        for (let i = 0; i < this.rawTrailers.length; i += 2) (out[this.rawTrailers[i].toLowerCase()] ||= []).push(this.rawTrailers[i + 1]);
        return out;
    }
    get headersDistinct() {
        const out = Object.create(null);
        for (let i = 0; i < this.rawHeaders.length; i += 2) (out[this.rawHeaders[i].toLowerCase()] || (out[this.rawHeaders[i].toLowerCase()] = [])).push(this.rawHeaders[i + 1]);
        return out;
    }
}

// What every one starts with: a field of its own only once it changes.
Object.assign(IncomingMessage.prototype, {
    _over: false,  // nobody read it, and nobody will: it is as one that ended
    _short: 0,
    _kept: null,  // chunks
    _keptSize: 0,
    _flows: null,  // the state's `flowing`, for later
    _reader: null,  // the iteration that waits for them
    _early: null,  // while the listener runs: the whole body when it came with the head, for an iteration's first call
    _headers: null,
    _rawHeaders: null,
    _trailers: null,
    _rawTrailers: null,
});

lazyState(IncomingMessage.prototype, '_readableState', (req, own) => {
    const state = own(new Readable.ReadableState(undefined, req, false));
    const short = req._short;
    req._short = 0;
    if (req._over || short === kEnded) {
        state.ended = state.endEmitted = state.destroyed = state.closed = true;
        state.closeEmitted = req._over;
        state.flowing = req._flows;
        if (short === kEnded) req._short = kEnded;  // (closeShort is on its way)
        return state;
    }
    if (req._kept !== null) {
        state.buffer = req._kept;
        state.length = req._keptSize;
        req._kept = null;
    }
    if (short === kStarting) Readable.prototype.resume.call(req);
    if (short === kFlowing) {
        // The flow goes on with the next tick, unless the program pauses it now.
        state.flowing = true;
        // (A connection that is held back must be asked for more: _read does.)
        state.reading = !(req.socket && req.socket.isPaused());
        if (!req.complete && state.length > 0) streamIteration.flowOn(req);
    }
    const reader = req._reader;
    if (reader !== null) {
        req._reader = null;
        streamIteration.join(reader);
    }
    if (req.complete) req.push(null);
    if (short === kFlowing) state.sync = false;
    return state;
});

// ---- OutgoingMessage: headers kept by lower-case name ----
// (Key, name, value, key, name, value, ...: a message has few, and an array of them costs less than a Map.)
const kNoHeaders = [];  // of a message with none yet; never changed
function headerAt(headers, key) {
    for (let i = 0; i < headers.length; i += 3) if (headers[i] === key) return i;
    return -1;
}
class OutgoingMessage extends Writable {
    constructor(options) {
        // Not destroyed at 'finish' (Node's outgoing messages are not): a client request is in flight then.
        super(options === internal.lazyStream ? options : { autoDestroy: false });
        this._headers = kNoHeaders;
        this.headersSent = false;
        this.sendDate = true;
        this.finished = false;
        this.chunkedEncoding = false;
        this.shouldKeepAlive = true;
        this.strictContentLength = false;
        this.useChunkedEncodingByDefault = true;
        this.maxHeadersCount = null;
        this._chunks = null;
    }
    setHeader(name, value) {
        if (this.headersSent) {
            const e = new Error('Cannot set headers after they are sent to the client');
            e.code = 'ERR_HTTP_HEADERS_SENT';
            throw e;
        }
        const key = lowerName(name);
        if (Array.isArray(value)) for (const v of value) validateHeaderValue(name, v);
        else if (typeof value !== 'number') validateHeaderValue(name, value);
        const headers = this._headers;
        if (headers === kNoHeaders) {
            this._headers = [key, String(name), value];
            return this;
        }
        const at = headerAt(headers, key);
        if (at < 0) headers.push(key, String(name), value);
        else {
            headers[at + 1] = String(name);
            headers[at + 2] = value;
        }
        return this;
    }
    setHeaders(headers) { for (const [k, v] of headers instanceof Map || (headers && typeof headers.entries === 'function') ? headers.entries() : Object.entries(headers)) this.setHeader(k, v); return this; }
    appendHeader(name, value) {
        const headers = this._headers, at = headerAt(headers, String(name).toLowerCase());
        if (at < 0 || this.headersSent) return this.setHeader(name, value);
        for (const v of [].concat(value)) validateHeaderValue(name, v);
        headers[at + 2] = [].concat(headers[at + 2], value);
        return this;
    }
    getHeader(name) { const at = headerAt(this._headers, String(name).toLowerCase()); return at < 0 ? undefined : this._headers[at + 2]; }
    getHeaders() { const o = Object.create(null), h = this._headers; for (let i = 0; i < h.length; i += 3) o[h[i]] = h[i + 2]; return o; }
    getHeaderNames() { return this._headers.filter((_, i) => i % 3 === 0); }
    getRawHeaderNames() { return this._headers.filter((_, i) => i % 3 === 1); }
    hasHeader(name) { return headerAt(this._headers, String(name).toLowerCase()) >= 0; }
    removeHeader(name) {
        if (this.headersSent) {
            const e = new Error('Cannot remove headers after they are sent to the client');
            e.code = 'ERR_HTTP_HEADERS_SENT';
            throw e;
        }
        const at = headerAt(this._headers, String(name).toLowerCase());
        if (at >= 0) this._headers.splice(at, 3);
    }
    flushHeaders() {}
    _flatHeaders() {
        const flat = [], headers = this._headers;
        for (let i = 0; i < headers.length; i += 3) {
            const name = headers[i + 1], value = headers[i + 2];
            if (Array.isArray(value)) for (const v of value) flat.push(name, String(v));
            else flat.push(name, String(value));
        }
        return flat;
    }
    _write(chunk, encoding, cb) {
        if (this._chunks === null) this._chunks = [];
        this._chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk);
        cb();
    }
    _body() { return this._chunks.length === 1 ? this._chunks[0] : Buffer.concat(this._chunks); }
}

// ---- ServerResponse ----
class ServerResponse extends OutgoingMessage {
    constructor(req) {
        super(internal.lazyStream);
        this._lazy = true;
        this.req = req;
        this.statusCode = 200;
        this.statusMessage = undefined;
        this.socket = null;
        this._held = null;       // what is written before there is a socket
        this._hasBody = req.method !== 'HEAD';
        if (req.httpVersionMinor === 0) this.useChunkedEncodingByDefault = false;
    }
    get connection() { return this.socket; }
    writeHead(statusCode, statusMessage, headers) {
        if (this.headersSent) throw makeError(Error, 'ERR_HTTP_HEADERS_SENT', 'Cannot write headers after they are sent to the client');
        const code = statusCode | 0;
        if (code < 100 || code > 999) throw makeError(RangeError, 'ERR_HTTP_INVALID_STATUS_CODE', `Invalid status code: ${statusCode}`);
        if (typeof statusMessage === 'string') this.statusMessage = statusMessage;
        else {
            this.statusMessage ||= STATUS_CODES[code] || 'unknown';
            if (statusMessage) headers = statusMessage;
        }
        if (this.statusMessage !== STATUS_CODES[code] && kInvalidValue.test(this.statusMessage)) throw makeError(TypeError, 'ERR_INVALID_CHAR', 'Invalid character in statusMessage');
        this.statusCode = code;
        if (Array.isArray(headers)) {
            for (let i = 0; i < headers.length; i += 2) this.appendHeader(headers[i], headers[i + 1]);
        } else if (headers) {
            for (const k of Object.keys(headers)) this.setHeader(k, headers[k]);
        }
        this._makeHead();
        this.headersSent = true;
        return this;
    }
    _makeHead() {
        const headers = this._headers, code = this.statusCode;
        let date = this.sendDate, known = false, connection = false, transfer = false;
        if (code === 204 || code === 304 || code < 200) this._hasBody = false;
        let head = code === 200 && this.statusMessage === 'OK' ? 'HTTP/1.1 200 OK\r\n' : `HTTP/1.1 ${code} ${this.statusMessage}\r\n`;
        for (let i = 0; i < headers.length; i += 3) {
            const key = headers[i], name = headers[i + 1], value = headers[i + 2];
            if (key === 'content-length') known = true;
            else if (key === 'date') date = false;
            else if (key === 'connection') connection = true;
            else if (key === 'transfer-encoding') transfer = true;
            if (Array.isArray(value)) for (const v of value) head += `${name}: ${v}\r\n`;
            else head += `${name}: ${value}\r\n`;
        }
        if (connection) {
            if (date) head += dateLine();
            if (/\bclose\b/i.test(this.getHeader('connection'))) this._last = true;
        } else if (this.shouldKeepAlive && (known || this.useChunkedEncodingByDefault)) {
            const server = this.socket && this.socket.server;
            head += commonLines(date, server && server.keepAliveTimeout > 0 ? Math.floor(server.keepAliveTimeout / 1000) : -1);
        } else {
            this._last = true;
            head += date ? dateLine() + 'Connection: close\r\n' : 'Connection: close\r\n';
        }
        if (transfer) this.chunkedEncoding = this._hasBody && /\bchunked\b/i.test(this.getHeader('transfer-encoding'));
        else if (!known && this._hasBody) {
            if (!this.useChunkedEncodingByDefault) this._last = true;
            else if (this._length !== undefined) head += `Content-Length: ${this._length}\r\n`;
            else {
                head += 'Transfer-Encoding: chunked\r\n';
                this.chunkedEncoding = true;
            }
        }
        this._head = head + '\r\n';
    }
    flushHeaders() {
        if (!this.headersSent) this.writeHead(this.statusCode);
        if (this._parts !== null) this._flushParts();
        else if (!this._headOut) this._sendPart(kNothing, false);
    }
    writeContinue(cb) { this._out(Buffer.from('HTTP/1.1 100 Continue\r\n\r\n'), cb); }
    writeProcessing() {}
    writeEarlyHints() {}
    assignSocket(socket) {
        this.socket = socket;
        if (this._held !== null && this._held.length > 0) for (const [data, cb] of this._held.splice(0)) this._out(data, cb);
    }
    detachSocket() { this.socket = null; }
    setTimeout(ms, cb) { if (cb) this.once('timeout', cb); if (this.socket) this.socket.setTimeout(ms); return this; }
    /// To the connection; `cb` once the bytes are out. (A connection that is gone is no error of the response's.)
    _out(data, cb) {
        if (this.socket === null) { if (this._held === null) this._held = []; this._held.push([data, cb]); }
        else this.socket.write(data, cb && (() => cb()));
    }
    write(chunk, encoding, cb) {
        if (this.finished) {
            // (Told here, not by the stream: what end() began goes on.)
            const e = makeError(Error, 'ERR_STREAM_WRITE_AFTER_END', 'write after end');
            const done = typeof encoding === 'function' ? encoding : cb;
            process.nextTick(() => { if (done) done(e); if (!this.destroyed) this.emit('error', e); });
            return false;
        }
        if (!this.headersSent) this.writeHead(this.statusCode);
        if (cb === undefined && this._exchange !== null && this._lazy && !this._slow && this._hold(chunk, encoding)) return true;
        if (this._parts !== null) this._flushParts();
        return super.write(chunk, encoding, cb);
    }
    end(chunk, encoding, cb) {
        if (typeof chunk === 'function') { cb = chunk; chunk = encoding = undefined; }
        else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
        if (!this.headersSent) {
            this._length = chunk === undefined || chunk === null ? 0 : typeof chunk === 'string' ? Buffer.byteLength(chunk, encoding) : chunk.byteLength;
            this.writeHead(this.statusCode);
        }
        this.finished = true;
        if (this._lazy && this._exchange !== null && this._phase === 0 && !this._slow && this._sendWhole(chunk, encoding, cb)) return this;
        if (this._parts !== null) this._flushParts();
        this._ending = this.writableLength === 0;
        return super.end(chunk, encoding, cb);
    }
    get writable() { return true; }  // (as Node's, also after its end)
    set writable(value) {}
    get writableEnded() { return this._lazy ? this._phase > 0 : this._writableState.ending; }
    get writableFinished() { return this._lazy ? this._phase > 1 : this._writableState.finished; }
    /// Keeps a part of the body for the write at the end of this turn. False: the streams take it.
    _hold(chunk, encoding) {
        let size;
        if (typeof chunk === 'string') {
            if (encoding && encoding !== 'utf8' && encoding !== 'utf-8') return false;
            size = Buffer.byteLength(chunk);
        } else if (chunk instanceof Uint8Array) {
            size = chunk.byteLength;
        } else {
            return false;
        }
        if (this._partsSize + size > 65000) return false;
        if (this._parts === null) {
            if (this.socket === null || !this.socket._clear()) return false;
            this._parts = [];
            if (!this._exchange.handling) tick(flushParts, this);  // (else the connection does it after the listener)
        }
        if (this._hasBody && size > 0) this._addPart(chunk, size);
        return true;
    }
    _addPart(chunk, size) {
        if (typeof chunk !== 'string') this._partsText = false;
        this._parts.push(chunk);
        this._partsSize += size;
    }
    /// Writes the head, when it is not out, with the parts kept, and the end of a chunked body when `last`. Gives what the
    /// socket's _writeParts gives.
    _writeKept(last, done) {
        const parts = this._parts, size = this._partsSize;
        this._parts = null;
        this._partsSize = 0;
        const body = size === 0 ? null : parts.length === 1 ? parts[0] : this._partsText ? parts.join('')
            : Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : part)));
        this._partsText = true;
        return this._writeBody(body, size, last, done);
    }
    _writeBody(body, size, last, done) {
        let head = this._headOut ? '' : this._head, tail = '';
        this._headOut = true;
        if (this.chunkedEncoding) {
            if (size > 0) { head += size.toString(16) + '\r\n'; tail = '\r\n'; }
            if (last) tail += '0\r\n\r\n';
        }
        return head === '' && size === 0 && tail === '' ? 0 : this.socket._writeParts(head, body, size, tail, done);
    }
    _flushParts() {
        if (this._parts === null || this.socket === null) return;
        const exchange = this._exchange, result = this._writeKept(false, exchange.flushed);
        if (result === true) this._slow = true;
        else if (result !== 0) exchange.flushed(result);
    }
    /// The whole response, or the rest of it, in one write past the streams, when nothing waits in the socket.
    /// False when that is not so: then the streams do it.
    _sendWhole(chunk, encoding, cb) {
        const socket = this.socket;
        if (socket === null || !socket._clear()) return false;
        let size = 0;
        if (typeof chunk === 'string') {
            if (encoding && encoding !== 'utf8' && encoding !== 'utf-8') {
                if (!Buffer.isEncoding(encoding)) return false;
                chunk = Buffer.from(chunk, encoding);
                size = chunk.length;
            } else {
                size = this._length !== undefined ? this._length : Buffer.byteLength(chunk);
            }
        } else if (chunk instanceof Uint8Array) {
            size = chunk.byteLength;
        } else if (chunk === undefined || chunk === null) {
            chunk = null;
        } else {
            return false;
        }
        if (!this._hasBody || size === 0) { chunk = null; size = 0; }
        this._endOut = true;
        this._phase = 1;
        if (typeof cb === 'function') this._endCallback = cb;
        emit0(this, 'prefinish');
        const exchange = this._exchange;
        if (chunk !== null && this._parts !== null) this._addPart(chunk, size);
        const result = this._parts === null ? this._writeBody(chunk, size, true, exchange.written) : this._writeKept(true, exchange.written);
        if (result !== true) exchange.onWritten(result);
        return true;
    }
    _finishWhole() {
        if (this._phase !== 1) return;
        if (!this._lazy) {
            if (this._writableState.destroyed) return;
            this._writableState.finished = true;
        }
        this._phase = 2;
        const cb = this._endCallback;
        this._endCallback = null;
        if (cb !== null) cb();
        emit0(this, 'finish');
        this._exchange.onFinish(this.req, this);
    }
    /// A part of the body, after the head when that is not written yet, and before the end of a chunked body when `last`.
    _sendPart(chunk, last, cb) {
        const parts = [];
        if (!this._headOut) {
            this._headOut = true;
            parts.push(Buffer.from(this._head, 'latin1'));
        }
        if (this.chunkedEncoding) {
            if (chunk.length > 0) parts.push(Buffer.from(chunk.length.toString(16) + '\r\n'), chunk, kCrlf);
            if (last) {
                this._endOut = true;
                parts.push(kLastChunk);
            }
        } else if (this._hasBody && chunk.length > 0) {
            parts.push(chunk);
        }
        if (parts.length > 0) this._out(parts.length === 1 ? parts[0] : Buffer.concat(parts), cb);
        else if (cb) cb();
    }
    _write(chunk, encoding, cb) { this._sendPart(chunk, this._ending, cb); }
    _final(cb) {
        if (this._headOut && (this._endOut || !this.chunkedEncoding)) cb();
        else this._sendPart(kNothing, true, cb);
    }
    _destroy(err, cb) {
        if (!this.writableFinished && this.socket) this.socket.destroy(err);
        cb(err);
    }
}
// What every one starts with: a field of its own only once it changes.
Object.assign(ServerResponse.prototype, {
    _phase: 0,  // of a response in one piece: 1 given to the socket, 2 finished, 3 closed
    _exchange: null,  // the server's connection, which takes a response in one piece past the stream
    _endCallback: null,
    _parts: null,  // what write() took in this turn, for one write to the socket
    _partsSize: 0,
    _partsText: true,  // they are all text
    _slow: false,  // the peer reads slowly: the streams from here, which hold the program back
    _head: null,  // the head's text, once it is made
    _headOut: false,  // it is written
    _endOut: false,  // so is the end of a chunked body
    _ending: false,  // the next write is the last
    _length: undefined,  // the size of the whole body, when end() gives it at once
    _last: false,  // the connection ends after this response
});

lazyState(ServerResponse.prototype, '_writableState', (res, own) => {
    const state = own(new Writable.WritableState({ autoDestroy: false }, res, false));
    if (res._phase > 0) state.ending = state.ended = state.finalCalled = state.prefinished = true;
    if (res._phase > 1) state.finished = true;
    if (res._phase > 2) state.destroyed = state.closed = state.closeEmitted = true;
    else if (res._phase === 0 && res._exchange !== null) res.once('finish', () => res._exchange.onFinish(res.req, res));
    return state;
});
function flushParts(res) { res._flushParts(); }
let dateText = '';
function dropDate() { dateText = commonText = ''; }
/// The Date header, made once a second: a timer drops it with the second (as Node).
function dateLine() {
    if (dateText === '') {
        const now = new Date();
        dateText = `Date: ${now.toUTCString()}\r\n`;
        require('internal/timers').setTimeout(dropDate, 1000 - now.getMilliseconds()).unref();  // (not a test's fake one)
    }
    return dateText;
}
let commonText = '', commonDate = false, commonSeconds = 0;
/// The Date (when `date`), Connection and Keep-Alive headers of a connection that goes on; seconds < 0: no Keep-Alive.
function commonLines(date, seconds) {
    if (commonText === '' || commonDate !== date || commonSeconds !== seconds) {
        commonDate = date;
        commonSeconds = seconds;
        commonText = (date ? dateLine() : '') + 'Connection: keep-alive\r\n' + (seconds < 0 ? '' : `Keep-Alive: timeout=${seconds}\r\n`);
    }
    return commonText;
}
const kNothing = Buffer.alloc(0), kCrlf = Buffer.from('\r\n'), kLastChunk = Buffer.from('0\r\n\r\n');

// ---- Server ----
const Server = serverOn(require('node/net').Server);
function createServer(options, listener) { return new Server(options, listener); }

// ---- the client ----
class Agent extends EventEmitter {
    constructor(options = {}) {
        super();
        this.options = options;
        this.keepAlive = !!options.keepAlive;
        this.maxSockets = options.maxSockets || Infinity;
        this.maxFreeSockets = options.maxFreeSockets || 256;
        this.sockets = {};
        this.freeSockets = {};
        this.requests = {};
        this.defaultPort = 80;
        this.protocol = 'http:';
        this.keepAliveMsecs = options.keepAliveMsecs || 1000;
        this.scheduling = options.scheduling || 'lifo';
        this.maxTotalSockets = options.maxTotalSockets;
        this.totalSocketCount = 0;
        this.agentKeepAliveTimeoutBuffer = options.agentKeepAliveTimeoutBuffer || 1000;
    }
    destroy() {}
    /// The name of the connections an agent keeps for one destination.
    getName(options = {}) {
        let name = `${options.host || 'localhost'}:${options.port || ''}:${options.localAddress || ''}`;
        if (options.family === 4 || options.family === 6) name += `:${options.family}`;
        return name;
    }
    createConnection(...args) { return require('node/net').createConnection(...args); }
}
const globalAgent = new Agent({ keepAlive: true });

/// The TLS settings of a request of node:https: its own options over the agent's. `checked`: the check of the certificate's
/// name, which also keeps the certificate for response.socket.getPeerCertificate().
const kTlsNames = ['ca', 'cert', 'key', 'pfx', 'passphrase', 'ciphers', 'minVersion', 'maxVersion', 'secureProtocol', 'servername', 'checkServerIdentity', 'secureContext', 'rejectUnauthorized'];
const peers = new Map();  // a host's name -> the certificate its last connection gave
const checkers = new WeakMap();  // checkServerIdentity -> the function that calls it: [judging, only looking]
function secureOptions(options, agentOptions) {
    const o = {};
    for (const name of kTlsNames) { const v = options[name] !== undefined ? options[name] : agentOptions[name]; if (v !== undefined && v !== null) o[name] = v; }
    const tls = require('internal/tls_options');
    const settings = o.secureContext ? { ...require('node/tls').SecureContext.settingsOf(o.secureContext) } : tls.nodeSettings(o, true);
    settings.name = o.servername;
    if (process.platform === 'win32') return settings;  // (the certificate is not given there: the native side checks its name)
    const check = o.checkServerIdentity || require('node/tls').checkServerIdentity;
    const accept = o.rejectUnauthorized === false || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0';
    let both = checkers.get(check);
    if (both === undefined) {
        const keep = (host, cert) => { if (peers.size >= 256) peers.clear(); peers.set(host, cert); };
        checkers.set(check, both = [(host, cert) => { keep(host, cert); return check(host, cert); }, (host, cert) => { keep(host, cert); }]);
    }
    settings.checked = { checkServerIdentity: both[accept ? 1 : 0] };
    return settings;
}
function peerCertificate(request) { return (request.res && peers.get(request._secure.name || request.host)) || {}; }

class ClientRequest extends OutgoingMessage {
    constructor(input, options, cb) {
        super();
        if (typeof input === 'string' || input instanceof URL) {
            const u = input instanceof URL ? input : new URL(input);
            if (typeof options === 'function') { cb = options; options = {}; }
            options = Object.assign({ protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search }, options);
            if (u.username) options.auth = `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
        } else {
            cb = options;
            options = input || {};
        }
        // node:https makes these with `_defaultProtocol` 'https:'.
        const expected = options._defaultProtocol || 'http:';
        if (options.protocol && options.protocol !== expected) {
            const e = new TypeError(`Protocol "${options.protocol}" not supported. Expected "${expected}"`);
            e.code = 'ERR_INVALID_PROTOCOL';
            throw e;
        }
        this._tls = expected === 'https:';
        const agentOptions = (options.agent && options.agent.options) || {};
        this._insecure = this._tls && (options.rejectUnauthorized === false || agentOptions.rejectUnauthorized === false ||
            process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0');
        if (this._tls) this._secure = secureOptions(options, agentOptions);
        if (cb) this.once('response', cb);
        this.method = (options.method || 'GET').toUpperCase();
        this.host = (options.hostname || options.host || 'localhost').replace(/^\[|\]$/g, '');
        this.port = Number(options.port) || (this._tls ? 443 : 80);
        this.path = options.path || '/';
        this.protocol = expected;
        this.aborted = false;
        this.reusedSocket = false;
        this.agent = options.agent === undefined ? globalAgent : options.agent;
        this.timeout = options.timeout;
        this._timeout = options.timeout;
        this._id = null;
        const headers = options.headers || {};
        if (Array.isArray(headers)) for (let i = 0; i < headers.length; i += 2) this.appendHeader(headers[i], headers[i + 1]);
        else for (const k of Object.keys(headers)) this.setHeader(k, headers[k]);
        if (options.auth && !this.hasHeader('authorization')) this.setHeader('Authorization', 'Basic ' + Buffer.from(options.auth).toString('base64'));
        if (options.signal) {
            if (options.signal.aborted) process.nextTick(() => this.destroy(abortError()));
            else options.signal.addEventListener('abort', () => this.destroy(abortError()), { once: true });
        }
        // What comes back runs in the async context that made the request.
        const context = asyncContext.used ? asyncContext.get() : undefined;
        this.on('finish', () => {
            if (!asyncContext.used) return this._send();
            const around = asyncContext.enter(context);
            try { this._send(); } finally { asyncContext.set(around); }
        });
        this.socket = { ...(this._tls ? { encrypted: true, authorized: !this._insecure, getPeerCertificate: () => peerCertificate(this) } : null), setTimeout() {}, setNoDelay() {}, setKeepAlive() {}, on() { return this; }, once() { return this; }, destroy() {}, remoteAddress: this.host };
        this._options = options;
        process.nextTick(() => {
            if (!this.aborted) this._upgrades();
            this.emit('socket', this.socket);
        });
        diagnostics.publish('http.client.request.created', { request: this });
    }
    get connection() { return this.socket; }
    onSocket(socket) { this.socket = socket; process.nextTick(() => this.emit('socket', socket)); }
    clearTimeout(cb) { this.setTimeout(0, cb); }
    /// Whether the request asks for another protocol: then it has a socket of its own, from the first call on.
    _upgrades() {
        if (this._upgrade !== undefined) return true;
        if (!this.hasHeader('upgrade') || !/\bupgrade\b/i.test(this.getHeader('connection'))) return false;
        this._upgrade = require('internal/http_upgrade');
        this.socket = this._upgrade.connect(this, this._options);
        return true;
    }
    _send() {
        if (this.headersSent) return;
        this.headersSent = true;
        this.finished = true;
        const body = this._chunks !== null && this._chunks.length ? this._body() : null;
        if (!this.aborted && this._upgrades()) return this._upgrade.send(this, body, IncomingMessage);
        const { outgoingHeaders, hostHeader } = require('internal/http_fetch');
        const outgoing = outgoingHeaders(this._flatHeaders(), hostHeader(this.host, this.port, this._tls ? 443 : 80), null,
            body === null ? (this.method === 'GET' || this.method === 'HEAD' ? null : 0) : body.length, false);
        const res = new IncomingMessage(this.socket);
        let done = false;
        if (this._tls) {
            const settings = this._secure;
            if (!settings.serverName && settings.name && settings.name !== this.host) settings.serverName = settings.name;
            this._session = require('internal/tls_options').poolFor(settings.checked, undefined, false, settings);
        }
        diagnostics.publish('http.client.request.start', { request: this });
        const onMore = (_, chunk, ended) => {
            if (chunk !== null) res.push(adopt(chunk));
            if (!ended) return;
            done = true;
            res.complete = true;
            res.push(null);
            this.emit('close');
        };
        this._id = nclient.request(this, [
            (_, status, reason, flat, chunk, ended) => {
                res.statusCode = status;
                res.statusMessage = reason;
                res.rawHeaders = flat;
                res.headers = headersObject(flat);
                this.res = res;
                diagnostics.publish('http.client.response.finish', { request: this, response: res });
                this.emit('response', res);
                if (this.listenerCount('response') === 0) res.resume();
                if (chunk !== null || ended) onMore(null, chunk, ended);
            },
            onMore,
            (_, code, message) => {
                if (done) return;
                const [name] = native.fs.errname(-code);
                const refused = code === native.fs.errno.ECONNREFUSED;
                const own = /^checkServerIdentity \d+$/.test(message || '') ? require('internal/tls_options').refusalOf(message) : undefined;
                const e = own || new Error(refused ? `connect ECONNREFUSED ${this.host}:${this.port}` : `${message}`);
                if (own === undefined) e.code = name;
                const tls = /^certificate verify failed: (.*)$/.exec(message || '');
                if (tls) {
                    e.message = tls[1].replace('self-signed', 'self signed');
                    e.code = require('internal/tls_options').verifyCodeOf(tls[1]);
                }
                if (own === undefined) {
                    e.errno = -code;
                    e.syscall = refused ? 'connect' : 'read';
                    e.address = this.host;
                    e.port = this.port;
                }
                if (this.aborted) return;
                diagnostics.publish('http.client.request.error', { request: this, error: e });
                if (this.res) this.res.destroy(e);
                else this.emit('error', e);
                this.emit('close');
            }],
            this.method, this.host, this.port, (this._tls ? 1 : 0) | (this._insecure ? 2 : 0) | (outgoing[1] ? 4 : 0), this.path, outgoing[0],
            body, this._timeout, this._session);
    }
    abort() { this.destroy(); }
    destroy(err) {
        if (this.aborted) return this;
        this.aborted = true;
        this._writableState.destroyed = true;
        if (this._id !== null) nclient.cancel(this._id, this._session);
        if (this._upgrade !== undefined) this.socket.destroy();
        if (err) {
            diagnostics.publish('http.client.request.error', { request: this, error: err });
            process.nextTick(() => this.emit('error', err));
        }
        process.nextTick(() => this.emit('close'));
        return this;
    }
    setTimeout(ms, cb) { this._timeout = ms; if (cb) this.once('timeout', cb); return this; }
    setNoDelay() {}
    setSocketKeepAlive() {}
}
function abortError() {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    e.code = 'ABORT_ERR';
    return e;
}

function request(input, options, cb) { return new ClientRequest(input, options, cb); }
function get(input, options, cb) {
    const r = new ClientRequest(input, options, cb);
    r.end();
    return r;
}

function validateHeaderName(name) {
    if (typeof name !== 'string' || !native.text.isToken(name)) {
        const e = new TypeError(`Header name must be a valid HTTP token ["${name}"]`);
        e.code = 'ERR_INVALID_HTTP_TOKEN';
        throw e;
    }
}
/// The key of a header's name; the names that were checked are kept.
const lowerNames = new Map();
function lowerName(name) {
    let key = lowerNames.get(name);
    if (key === undefined) {
        validateHeaderName(name);
        key = String(name).toLowerCase();
        if (lowerNames.size < 1024) lowerNames.set(name, key);
    }
    return key;
}
const kInvalidValue = /[^\t\x20-\x7e\x80-\xff]/;
function validateHeaderValue(name, value) {
    if (value === undefined) {
        const e = new TypeError(`Invalid value "${value}" for header "${name}"`);
        e.code = 'ERR_HTTP_INVALID_HEADER_VALUE';
        throw e;
    }
    const s = typeof value === 'string' ? value : String(value);
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if ((c <= 0x1f && c !== 9) || c === 0x7f || c > 0xff) {
            const e = new TypeError(`Invalid character in header content ["${name}"]`);
            e.code = 'ERR_INVALID_CHAR';
            throw e;
        }
    }
}

for (const C of [Server, IncomingMessage, OutgoingMessage, ServerResponse, ClientRequest, Agent]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

module.exports = {
    STATUS_CODES, METHODS, Server, createServer, IncomingMessage, OutgoingMessage, ServerResponse, ClientRequest, Agent,
    globalAgent, request, get, validateHeaderName, validateHeaderValue, maxHeaderSize: internal.maxHeaderSize || 16384,
    setMaxIdleHTTPParsers() {},
    get WebSocket() { return globalThis.WebSocket; },
    get CloseEvent() { return globalThis.CloseEvent; },
    get MessageEvent() { return globalThis.MessageEvent; },
};
