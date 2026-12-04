// node:http (match-bun.md T5-11) on the same natives as Bun.serve and fetch: libhttp's server attached to the loop,
// and libhttp's client. Request bodies come whole (libhttp reads them first); a response is sent at end().
'use strict';

const adopt = require('internal/adopt');

const EventEmitter = require('node/events');
const { Readable, Writable, Duplex } = require('node/stream');
const nserve = native.serve;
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

function headersObject(flat) {
    const headers = Object.create(null);
    for (let i = 0; i < flat.length; i += 2) {
        const k = flat[i].toLowerCase();
        const v = flat[i + 1];
        if (headers[k] === undefined) headers[k] = k === 'set-cookie' ? [v] : v;
        else if (k === 'set-cookie') headers[k].push(v);
        else if (k !== 'host' && k !== 'content-length' && k !== 'content-type' && k !== 'user-agent' && k !== 'authorization') headers[k] += ', ' + v;
    }
    return headers;
}

// ---- IncomingMessage ----
class IncomingMessage extends Readable {
    constructor(socket) {
        super();
        this.socket = socket;
        this.connection = socket;
        this.httpVersionMajor = 1;
        this.httpVersionMinor = 1;
        this.httpVersion = '1.1';
        this.complete = false;
        this.headers = {};
        this.rawHeaders = [];
        this.trailers = {};
        this.rawTrailers = [];
        this.aborted = false;
        this.upgrade = false;
        this.joinDuplicateHeaders = false;
        this.url = '';
        this.method = null;
        this.statusCode = null;
        this.statusMessage = null;
    }
    _read() {}
    setTimeout(ms, cb) { if (cb) this.once('timeout', cb); return this; }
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

// ---- OutgoingMessage: headers kept by lower-case name ----
class OutgoingMessage extends Writable {
    constructor() {
        // Not destroyed at 'finish' (Node's outgoing messages are not): a client request is in flight then.
        super({ autoDestroy: false });
        this._headers = new Map();  // lower -> [name, value]
        this.headersSent = false;
        this.sendDate = true;
        this.finished = false;
        this.chunkedEncoding = false;
        this.shouldKeepAlive = true;
        this.strictContentLength = false;
        this.useChunkedEncodingByDefault = true;
        this.maxHeadersCount = null;
        this._chunks = [];
    }
    setHeader(name, value) {
        if (this.headersSent) {
            const e = new Error('Cannot set headers after they are sent to the client');
            e.code = 'ERR_HTTP_HEADERS_SENT';
            throw e;
        }
        this._headers.set(String(name).toLowerCase(), [String(name), value]);
        return this;
    }
    setHeaders(headers) { for (const [k, v] of headers instanceof Map || (headers && typeof headers.entries === 'function') ? headers.entries() : Object.entries(headers)) this.setHeader(k, v); return this; }
    appendHeader(name, value) {
        const key = String(name).toLowerCase();
        const e = this._headers.get(key);
        if (!e) return this.setHeader(name, value);
        e[1] = [].concat(e[1], value);
        return this;
    }
    getHeader(name) { const e = this._headers.get(String(name).toLowerCase()); return e ? e[1] : undefined; }
    getHeaders() { const o = Object.create(null); for (const [k, [, v]] of this._headers) o[k] = v; return o; }
    getHeaderNames() { return [...this._headers.keys()]; }
    getRawHeaderNames() { return [...this._headers.values()].map((e) => e[0]); }
    hasHeader(name) { return this._headers.has(String(name).toLowerCase()); }
    removeHeader(name) {
        if (this.headersSent) {
            const e = new Error('Cannot remove headers after they are sent to the client');
            e.code = 'ERR_HTTP_HEADERS_SENT';
            throw e;
        }
        this._headers.delete(String(name).toLowerCase());
    }
    flushHeaders() {}
    _flatHeaders() {
        const flat = [];
        for (const [, [name, value]] of this._headers) {
            if (Array.isArray(value)) for (const v of value) flat.push(name, String(v));
            else flat.push(name, String(value));
        }
        return flat;
    }
    _write(chunk, encoding, cb) {
        this._chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk);
        cb();
    }
    _body() { return this._chunks.length === 1 ? this._chunks[0] : Buffer.concat(this._chunks); }
}

// ---- ServerResponse ----
class ServerResponse extends OutgoingMessage {
    constructor(req, requestId) {
        super();
        this.req = req;
        this.statusCode = 200;
        this.statusMessage = undefined;
        this._requestId = requestId;
        this.socket = req.socket;
        this.connection = req.socket;
        this.on('finish', () => this._send());
    }
    writeHead(statusCode, statusMessage, headers) {
        if (typeof statusMessage === 'object') { headers = statusMessage; statusMessage = undefined; }
        this.statusCode = statusCode;
        if (statusMessage !== undefined) this.statusMessage = statusMessage;
        if (Array.isArray(headers)) {
            for (let i = 0; i < headers.length; i += 2) this.appendHeader(headers[i], headers[i + 1]);
        } else if (headers) {
            for (const k of Object.keys(headers)) this.setHeader(k, headers[k]);
        }
        return this;
    }
    writeContinue() {}
    writeProcessing() {}
    writeEarlyHints() {}
    assignSocket() {}
    detachSocket() {}
    setTimeout(ms, cb) { if (cb) this.once('timeout', cb); return this; }
    _send() {
        if (this.headersSent) return;
        if (this.sendDate && !this.hasHeader('date')) this.setHeader('Date', new Date().toUTCString());
        this.headersSent = true;
        this.finished = true;
        const body = this.req.method === 'HEAD' ? null : this._body();
        nserve.respond(this._requestId, this.statusCode, this._flatHeaders(), body);
        process.nextTick(() => this.emit('close'));
    }
}

// ---- Server ----
/// The connection of an 'upgrade' request: a Duplex over libhttp's raw connection.
class UpgradeSocket extends Duplex {
    constructor(rawId, address, localPort, encrypted) {
        super({ allowHalfOpen: true, emitClose: false, decodeStrings: false });
        this._rawId = rawId;
        const colon = address.lastIndexOf(':');
        this.remoteAddress = (colon > 0 ? address.slice(0, colon) : address).replace(/^\[|\]$/g, '');
        this.remotePort = colon > 0 ? Number(address.slice(colon + 1)) : 0;
        this.remoteFamily = this.remoteAddress.includes(':') ? 'IPv6' : 'IPv4';
        this.localPort = localPort;
        this.encrypted = encrypted;
        this.bytesRead = 0;
        this.bytesWritten = 0;
        this._closed = false;
    }
    _onData(chunk) {
        this.bytesRead += chunk.length;
        if (!this.push(adopt(chunk))) nserve.rawPause(this._rawId, true);
    }
    _onClose() {
        this._closed = true;
        if (!this.readableEnded) this.push(null);
        if (!this.destroyed) this.destroy();
        else this.emit('close', false);
    }
    _read() { if (!this._closed) nserve.rawPause(this._rawId, false); }
    _write(chunk, encoding, cb) {
        const data = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk;
        this.bytesWritten += data.length;
        cb(nserve.rawWrite(this._rawId, data) ? null : Object.assign(new Error('This socket has been ended by the other party'), { code: 'EPIPE' }));
    }
    _final(cb) { nserve.rawEnd(this._rawId); cb(); }
    _destroy(err, cb) {
        if (!this._closed) { this._closed = true; nserve.rawDestroy(this._rawId); }
        cb(err);
        process.nextTick(() => this.emit('close', !!err));
    }
    setNoDelay() { return this; }
    setKeepAlive() { return this; }
    setTimeout(ms, cb) { if (cb) this.once('timeout', cb); return this; }
    ref() { return this; }
    unref() { return this; }
    address() { return { port: this.localPort }; }
}

class Server extends EventEmitter {
    constructor(options, requestListener) {
        super();
        this.on('newListener', (event) => { if (event === 'upgrade' && this._id !== null) nserve.rawOn(this._id, true); });
        if (typeof options === 'function') { requestListener = options; options = {}; }
        this._options = options || {};
        if (requestListener) this.on('request', requestListener);
        this._id = null;
        this._port = null;
        this._host = null;
        this.listening = false;
        this.timeout = 0;
        this.keepAliveTimeout = 5000;
        this.headersTimeout = 60000;
        this.requestTimeout = 300000;
        this.maxHeadersCount = null;
        this.maxRequestsPerSocket = 0;
    }
    listen(...args) {
        let port = 0, host, cb;
        for (const a of args) {
            if (typeof a === 'function') cb = a;
            else if (typeof a === 'number' || (typeof a === 'string' && /^\d+$/.test(a))) port = Number(a);
            else if (typeof a === 'string') host = a;
            else if (a && typeof a === 'object') { if (a.port !== undefined) port = Number(a.port); if (a.host) host = a.host; }
        }
        if (cb) this.once('listening', cb);
        const hostname = host === undefined || host === '::' ? '0.0.0.0' : host === 'localhost' ? '127.0.0.1' : host;
        let r;
        try {
            r = nserve.listen({ hostname, port, maxRequestBodySize: this._options.maxRequestBodySize, tls: this._tls || undefined,
                raw: true, upgradeListeners: this.listenerCount('upgrade') > 0 },
                (id, method, target, headers, body, address) => this._onRequest(id, method, target, headers, body, address),
                undefined, this._rawHooks());
        } catch (e) {
            const err = new Error(`listen EADDRINUSE: address already in use ${host || '::'}:${port}`);
            err.code = 'EADDRINUSE';
            err.syscall = 'listen';
            err.port = port;
            process.nextTick(() => this.emit('error', err));
            return this;
        }
        this._id = r[0];
        this._port = r[1];
        this._host = host === undefined ? '::' : hostname;
        this.listening = true;
        process.nextTick(() => this.emit('listening'));
        return this;
    }
    // 'upgrade': a request with an Upgrade header leaves HTTP while anyone listens for it (libhttp's raw route).
    _rawHooks() {
        const sockets = (this._rawSockets = new Map());
        return {
            open: (rawId, head, address) => {
                const socket = new UpgradeSocket(rawId, address, this._port, !!this._tls);
                sockets.set(rawId, socket);
                const req = new IncomingMessage(socket);
                const lines = head.split('\r\n');
                const [method, target, version] = lines[0].split(' ');
                req.method = method;
                req.url = target;
                if (version === 'HTTP/1.0') { req.httpVersion = '1.0'; req.httpVersionMinor = 0; }
                const raw = [];
                for (const line of lines.slice(1)) {
                    const colon = line.indexOf(':');
                    if (colon > 0) raw.push(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
                }
                req.rawHeaders = raw;
                req.headers = headersObject(raw);
                req.upgrade = true;
                req.push(null);
                req.complete = true;
                if (this.listenerCount('upgrade') === 0) { socket.destroy(); return; }
                this.emit('upgrade', req, socket, Buffer.alloc(0));
            },
            data: (rawId, chunk) => { const s = sockets.get(rawId); if (s) s._onData(chunk); },
            end: (rawId) => { const s = sockets.get(rawId); if (s) s.push(null); },
            close: (rawId) => { const s = sockets.get(rawId); sockets.delete(rawId); if (s) s._onClose(); },
        };
    }
    _onRequest(id, method, target, headers, body, address) {
        const colon = address.lastIndexOf(':');
        // A stand-in for the connection: libhttp owns the socket. on-finished (Express) reads `readable` and `writable`.
        const socket = { remoteAddress: colon > 0 ? address.slice(0, colon) : address, remotePort: colon > 0 ? Number(address.slice(colon + 1)) : 0,
            remoteFamily: address.includes('.') ? 'IPv4' : 'IPv6', localPort: this._port, encrypted: !!this._tls, readable: true, writable: true,
            destroy() {}, setTimeout() {}, setNoDelay() {}, setKeepAlive() {}, on() { return this; }, once() { return this; },
            removeListener() { return this; }, end() {}, address: () => ({ port: this._port }) };
        const req = new IncomingMessage(socket);
        req.method = method;
        req.url = target;
        // Bun gives the names in lower case (node keeps them as sent).
        for (let i = 0; i < headers.length; i += 2) headers[i] = headers[i].toLowerCase();
        req.rawHeaders = headers;
        req.headers = headersObject(headers);
        if (body !== null) req.push(adopt(body));
        req.push(null);
        req.once('end', () => { req.complete = true; });
        const res = new ServerResponse(req, id);
        try {
            this.emit('request', req, res);
        } catch (e) {
            if (!res.headersSent) {
                res.statusCode = 500;
                res.end();
            }
            throw e;
        }
    }
    address() {
        if (!this.listening) return null;
        const family = this._host.includes(':') ? 'IPv6' : 'IPv4';
        return { address: this._host, family, port: this._port };
    }
    close(cb) {
        if (this._id !== null) {
            nserve.stop(this._id);
            this._id = null;
            this.listening = false;
            process.nextTick(() => { this.emit('close'); if (cb) cb(); });
        } else if (cb) {
            const e = new Error('Server is not running.');
            e.code = 'ERR_SERVER_NOT_RUNNING';
            process.nextTick(cb, e);
        }
        return this;
    }
    closeAllConnections() {}
    closeIdleConnections() {}
    setTimeout(ms, cb) { this.timeout = ms; if (cb) this.on('timeout', cb); return this; }
    ref() { if (this._id !== null) nserve.ref(this._id, true); return this; }
    unref() { if (this._id !== null) nserve.ref(this._id, false); return this; }
    [Symbol.asyncDispose]() { return new Promise((r) => this.close(r)); }
}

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
        this.on('finish', () => this._send());
        this.socket = { setTimeout() {}, setNoDelay() {}, setKeepAlive() {}, on() { return this; }, once() { return this; }, destroy() {}, remoteAddress: this.host };
        process.nextTick(() => this.emit('socket', this.socket));
    }
    get connection() { return this.socket; }
    onSocket(socket) { this.socket = socket; process.nextTick(() => this.emit('socket', socket)); }
    clearTimeout(cb) { this.setTimeout(0, cb); }
    _send() {
        if (this.headersSent) return;
        this.headersSent = true;
        this.finished = true;
        const body = this._chunks.length ? this._body() : null;
        const { outgoingHeaders, hostHeader } = require('internal/http_fetch');
        const outgoing = outgoingHeaders(this._flatHeaders(), hostHeader(this.host, this.port, this._tls ? 443 : 80), null,
            body === null ? (this.method === 'GET' || this.method === 'HEAD' ? null : 0) : body.length, false);
        const res = new IncomingMessage(this.socket);
        let done = false;
        this._id = nclient.request(
            { method: this.method, host: this.host, port: this.port, tls: this._tls, insecure: this._insecure, target: this.path,
              headers: outgoing[0], keepAlive: outgoing[1], body, timeout: this._timeout },
            (status, reason, flat) => {
                res.statusCode = status;
                res.statusMessage = reason;
                res.rawHeaders = flat;
                res.headers = headersObject(flat);
                this.res = res;
                this.emit('response', res);
                if (this.listenerCount('response') === 0) res.resume();
            },
            (chunk) => res.push(adopt(chunk)),
            () => {
                done = true;
                res.complete = true;
                res.push(null);
                this.emit('close');
            },
            (code, message) => {
                if (done) return;
                const [name] = native.fs.errname(-code);
                const refused = code === native.fs.errno.ECONNREFUSED;
                const e = new Error(refused ? `connect ECONNREFUSED ${this.host}:${this.port}` : `${message}`);
                e.code = name;
                const tls = /^certificate verify failed: (.*)$/.exec(message || '');
                if (tls) {
                    // Node's codes for OpenSSL's reasons.
                    e.message = tls[1];
                    e.code = /self.signed certificate$/.test(tls[1]) ? 'DEPTH_ZERO_SELF_SIGNED_CERT'
                        : /self.signed certificate in certificate chain/.test(tls[1]) ? 'SELF_SIGNED_CERT_IN_CHAIN'
                        : /unable to get local issuer/.test(tls[1]) ? 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
                        : /hostname mismatch|IP address mismatch/.test(tls[1]) ? 'ERR_TLS_CERT_ALTNAME_INVALID'
                        : /has expired/.test(tls[1]) ? 'CERT_HAS_EXPIRED' : 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
                }
                e.errno = -code;
                e.syscall = refused ? 'connect' : 'read';
                e.address = this.host;
                e.port = this.port;
                if (this.aborted) return;
                if (this.res) this.res.destroy(e);
                else this.emit('error', e);
                this.emit('close');
            });
    }
    abort() { this.destroy(); }
    destroy(err) {
        if (this.aborted) return this;
        this.aborted = true;
        if (this._id !== null) nclient.cancel(this._id);
        if (err) process.nextTick(() => this.emit('error', err));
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
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
        const e = new TypeError(`Header name must be a valid HTTP token ["${name}"]`);
        e.code = 'ERR_INVALID_HTTP_TOKEN';
        throw e;
    }
}
function validateHeaderValue(name, value) {
    if (value === undefined) {
        const e = new TypeError(`Invalid value "${value}" for header "${name}"`);
        e.code = 'ERR_HTTP_INVALID_HEADER_VALUE';
        throw e;
    }
    if (/[\r\n\0]/.test(String(value))) {
        const e = new TypeError(`Invalid character in header content ["${name}"]`);
        e.code = 'ERR_INVALID_CHAR';
        throw e;
    }
}

module.exports = {
    STATUS_CODES, METHODS, Server, createServer, IncomingMessage, OutgoingMessage, ServerResponse, ClientRequest, Agent,
    globalAgent, request, get, validateHeaderName, validateHeaderValue, maxHeaderSize: 16384,
    setMaxIdleHTTPParsers() {},
    get WebSocket() { return globalThis.WebSocket; },
    get CloseEvent() { return globalThis.CloseEvent; },
    get MessageEvent() { return globalThis.MessageEvent; },
};
