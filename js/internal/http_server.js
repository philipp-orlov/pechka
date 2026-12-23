// The server of node:http and node:https over node:net's and node:tls's sockets: serverOn(net.Server) is http.Server and
// serverOn(tls.Server) https.Server. The heads of the requests are read by libhttp's parser (natives_net.cpp readHead).
'use strict';

const { makeError } = require('internal/errors');
const diagnostics = require('internal/diagnostics');
const nnet = native.net;

const kConnection = Symbol('connection');
const kCrlf = Buffer.from('\r\n');
const kTaken = 1, kNoBody = 2;  // of a request's `_early` (node:http)
const kMinor = 1, kKeepAlive = 2, kTransfer = 4, kUpgrade = 8, kExpect = 16;  // the flags of a head
let http;  // node:http, once a request came

function finishWhole(res) { res._finishWhole(); }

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

/// One connection: its bytes as requests, one at a time (the next one waits for the response to the one before).
class Connection {
    constructor(server, socket) {
        this.server = server;
        this.socket = socket;
        this.buffer = null;     // bytes that wait: a part of a head or of a chunk's line, or the next requests
        this.req = null;        // the request whose body comes
        this.res = null;        // the response under way
        this.part = null;       // what comes next of the body: 'length', 'size', 'data', 'crlf' or 'trailers'
        this.left = 0;          // bytes to come of the body, or of the chunk
        this.trailerBytes = 0;
        this.served = false;    // it had a request
        this.closing = false;   // the response before was the last
        this.handling = false;  // the program's listener runs
        this.whole = false;     // and it gave the whole response
        this.since = 0;         // the start of the wait for a head, or of the request whose body comes; 0: since the last checkTime
        this.written = (err) => this.onWritten(err);
        this.flushed = (err) => this.onFlushed(err);
        this.listeners = {
            data: (chunk) => this.onData(chunk),
            end: () => this.onEnd(),
            error: (e) => this.onError(e),
            close: () => this.onClose(),
            timeout: () => this.onTimeout(),
        };
        for (const name of Object.keys(this.listeners)) socket.on(name, this.listeners[name]);
        socket[kConnection] = socket._http = this;
        if (server.timeout > 0) socket.setTimeout(server.timeout);
        // A socket of node:net's own: its native part reads the heads that come in one piece.
        this.id = socket._id === undefined ? null : socket._id;
        if (this.id !== null)
            nnet.httpHeads(this.id, (method, url, flags, lines, length, rest, size) => this.takeHead(method, url, flags, lines, length, rest, size), this.maxHead(), Buffer.prototype);
    }
    maxHead() { return this.server.maxHeaderSize || internal.maxHeaderSize || 16384; }
    /// A whole head, past the stream. Not true while the connection cannot take one: its bytes come to onData then.
    takeHead(method, url, flags, lines, length, rest, size) {
        const socket = this.socket, state = socket._readableState;
        if (this.req !== null || this.res !== null || this.buffer !== null || this.closing || !state.flowing || state.length !== 0 || state.sync ||
            state.destroyed || socket._events.data !== this.listeners.data) return false;
        if (socket._timeout > 0) socket._touch();
        socket.bytesRead += size;
        rest = this.begin(method, url, flags, lines, length, rest);
        if (rest !== null) this.onData(rest);
        return true;
    }
    onData(chunk) {
        if (this.closing) return;
        if (this.buffer !== null) {
            chunk = Buffer.concat([this.buffer, chunk]);
            this.buffer = null;
        }
        while (chunk !== null && chunk.length > 0) {
            if (this.req !== null) {
                chunk = this.onBody(chunk);
            } else if (this.res !== null) {
                this.buffer = chunk;
                if (chunk.length > 65536) this.socket.pause();
                return;
            } else {
                chunk = this.onHead(chunk);
            }
        }
    }
    /// Reads the head of a request; gives the bytes after it, or null when they are kept or the connection ends.
    onHead(chunk) {
        // (Empty lines before a request are no error.)
        let start = 0;
        while (chunk[start] === 13 || chunk[start] === 10) start++;
        if (start > 0) chunk = chunk.subarray(start);
        const head = nnet.parseHead(chunk, this.maxHead());
        if (head === null) { this.buffer = chunk; return null; }
        if (head.length === 2) return this.fail(head[0], head[1], chunk);
        return this.begin(head[1], head[2], head[3], head[4], head[5], head[0] === chunk.length ? null : chunk.subarray(head[0]));
    }
    /// The request of a head, given to the program; `chunk`: the bytes behind the head, or null. Gives what onHead gives.
    begin(method, url, flags, lines, length, chunk) {
        const server = this.server, socket = this.socket, options = server._options;
        if (http === undefined) http = require('node/http');
        const req = new (options.IncomingMessage || http.IncomingMessage)(socket);
        if (options.IncomingMessage === undefined) req._short = 1;
        req.method = method;
        req.url = url;
        if ((flags & kMinor) === 0) { req.httpVersion = '1.0'; req.httpVersionMinor = 0; }
        // Bun gives the names in lower case (node keeps them as sent).
        req._lines = lines;
        this.served = true;
        if ((flags & kUpgrade) !== 0 && /\bupgrade\b/i.test(req.headers.connection) && server.listenerCount('upgrade') > 0) {
            // The connection is the listener's from here.
            this.detach();
            req.upgrade = true;
            req.complete = true;
            req.push(null);
            server.emit('upgrade', req, socket, chunk === null ? Buffer.alloc(0) : chunk);
            return null;
        }
        const res = (this.res = new (options.ServerResponse || http.ServerResponse)(req));
        res.shouldKeepAlive = (flags & kKeepAlive) !== 0 && server.listening;
        res.assignSocket(socket);
        if (diagnostics.api !== null) {
            diagnostics.publish('http.server.response.created', { request: req, response: res });
            diagnostics.publish('http.server.request.start', { request: req, response: res, socket, server });
        }
        // Its finish comes to onFinish(): by its own path for a response in one piece, else by the event.
        if (options.ServerResponse === undefined) res._exchange = this;
        else res.once('finish', () => this.onFinish(req, res));
        this.req = req;
        this.left = length;
        this.part = (flags & kTransfer) !== 0 ? 'size' : 'length';
        this.since = 0;
        this.handling = true;
        if (req._short === 1 && this.part === 'length') {
            if (length === 0) req._early = kNoBody;
            else if (chunk !== null && chunk.length >= length) req._early = chunk.length === length ? chunk : chunk.subarray(0, length);
        }
        try {
            if ((flags & kMinor) !== 0 && (flags & kExpect) !== 0 && /\b100-continue\b/i.test(req.headers.expect)) {
                if (server.listenerCount('checkContinue') > 0) server.emit('checkContinue', req, res);
                else { res.writeContinue(); server.emit('request', req, res); }
            } else {
                internal.emit2(server, 'request', req, res);
            }
        } catch (e) {
            if (!res.headersSent) {
                res.statusCode = 500;
                res.end();
            }
            process.nextTick(() => { throw e; });
        }
        this.handling = false;
        if (this.req === null) { this.whole = false; return null; }  // the listener ended the connection
        if (req._early !== null) {
            if (req._early === kTaken) {
                chunk = chunk.length === length ? null : chunk.subarray(length);
                this.left = 0;
            }
            req._early = null;
        }
        if (res._parts) res._flushParts();
        if (this.part === 'length' && this.left === 0) this.endBody();
        if (this.whole) {
            this.whole = false;
            // Nobody waits for the 'finish': it is now.
            if (res._eventsCount === 0 && res._endCallback === null) res._finishWhole();
            else internal.tick(finishWhole, res);
        }
        return chunk;
    }
    /// A response in one piece is out, or failed.
    onWritten(err) {
        const res = this.res;
        if (res === null) return;
        if (err) this.socket.destroy(require('node/net')._errnoError(err, 'write'));
        if (this.handling) this.whole = true;
        else internal.tick(finishWhole, res);
    }
    /// Takes the body's bytes; gives the bytes after them, or null when they are kept or the connection ends.
    onBody(chunk) {
        if (this.part === 'length' || this.part === 'data') {
            const n = Math.min(this.left, chunk.length);
            this.left -= n;
            // (A reader that is behind holds the connection back; its next _read lets it go on.)
            // (A request the program is done with holds nothing: the rest of its body is dropped.)
            if (!this.req.push(n === chunk.length ? chunk : chunk.subarray(0, n)) && (this.req._short !== 0 || !this.req.destroyed)) this.socket.pause();
            if (this.req === null) return null;
            if (this.left === 0) {
                if (this.part === 'data') this.part = 'crlf';
                else this.endBody();
            }
            return n === chunk.length ? null : chunk.subarray(n);
        }
        const end = chunk.indexOf(kCrlf);
        if (end < 0) {
            if (chunk.length > 16384) return this.fail(431, 'line too long', chunk);
            this.buffer = chunk;
            return null;
        }
        const line = chunk.latin1Slice(0, end);
        if (this.part === 'crlf') {
            if (end !== 0) return this.fail(400, 'invalid chunk', chunk);
            this.part = 'size';
        } else if (this.part === 'size') {
            const size = /^([0-9a-fA-F]{1,12})[ \t]*(?:;.*)?$/.exec(line);
            if (size === null) return this.fail(400, 'invalid chunk size', chunk);
            this.left = parseInt(size[1], 16);
            this.part = this.left === 0 ? 'trailers' : 'data';
        } else if (end === 0) {
            this.endBody();
        } else {
            const colon = line.indexOf(':');
            this.trailerBytes += end;
            if (colon <= 0 || this.trailerBytes > 16384) return this.fail(colon <= 0 ? 400 : 431, 'invalid trailer', chunk);
            this.req.rawTrailers.push(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
        }
        return chunk.subarray(end + 2);
    }
    /// A part of a response is out, or failed.
    onFlushed(err) { if (err) this.socket.destroy(require('node/net')._errnoError(err, 'write')); }
    /// The program writes to the socket itself: what its response kept goes first.
    flush() { if (this.res !== null && this.res._parts) this.res._flushParts(); }
    endBody() {
        const req = this.req;
        this.req = null;
        this.part = null;
        if (this.trailerBytes > 0) {
            this.trailerBytes = 0;
            req.trailers = headersObject(req.rawTrailers);
        }
        req._bodyEnds();
        if (this.res === null) this.next();
        else if (this.socket.isPaused()) this.socket.resume();
    }
    /// The response is written.
    onFinish(req, res) {
        if (this.res !== res) return;
        this.res = null;
        if (diagnostics.api !== null) diagnostics.publish('http.server.response.finish', { request: req, response: res, socket: this.socket, server: this.server });
        if (res._lazy && res._eventsCount === 0) res._phase = 3;
        else process.nextTick(() => res.destroy());  // 'close'
        // What the program did not read is dropped.
        const unread = req._lazy && req.complete && req._eventsCount === 0;
        if (unread) req._over = true;
        if (res._last || !this.server.listening) { this.closing = true; this.socket.destroySoon(); return; }
        if (!unread && (req._short !== 0 ? req._short === 1 : !req.destroyed && !req.readableEnded)) req.resume();
        if (this.req === null) this.next();
    }
    /// The connection waits for a request, which may be there.
    next() {
        this.since = 0;
        const buffer = this.buffer;
        this.buffer = null;
        if (this.socket.isPaused()) this.socket.resume();
        if (buffer !== null) process.nextTick(() => this.onData(buffer));
    }
    /// A request that breaks the protocol or took too long.
    fail(status, message, packet) {
        const e = status === 408 ? makeError(Error, 'ERR_HTTP_REQUEST_TIMEOUT', 'Request timeout')
            : makeError(Error, status === 431 ? 'HPE_HEADER_OVERFLOW' : 'HPE_INVALID_CONSTANT', 'Parse Error: ' + message);
        if (packet !== undefined) e.rawPacket = packet;
        this.socket.removeListener('data', this.listeners.data);
        this.since = Infinity;
        if (!this.server.emit('clientError', e, this.socket)) {
            if (this.socket.writable && (this.res === null || !this.res.headersSent))
                this.socket.write(`HTTP/1.1 ${status} ${require('node/http').STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
            this.socket.destroySoon();
        }
        return null;
    }
    onEnd() {
        if (this.server.httpAllowHalfOpen && this.res !== null && this.req === null) { this.res._last = true; return; }
        this.abort();
        this.socket.end();
    }
    onError(e) { if (!this.server.emit('clientError', e, this.socket)) this.socket.destroy(); }
    onClose() { this.abort(); }
    /// The connection is gone before the end of the exchange.
    abort() {
        const req = this.res !== null ? this.res.req : this.req, res = this.res;
        this.req = this.res = null;
        if (req !== null && !req.destroyed) req.destroy(makeError(Error, 'ECONNRESET', 'aborted'));
        if (res !== null) res.destroy();
    }
    onTimeout() {
        const { req, res, socket } = this;
        const taken = [req !== null && req.emit('timeout', socket), res !== null && res.emit('timeout', socket), this.server.emit('timeout', socket)];
        if (!taken.includes(true)) socket.destroy();
    }
    detach() {
        const socket = this.socket;
        for (const name of Object.keys(this.listeners)) socket.removeListener(name, this.listeners[name]);
        socket[kConnection] = socket._http = undefined;
        if (this.id !== null) nnet.httpHeads(this.id, undefined);
        socket.setTimeout(0);
        socket._readableState.flowing = null;  // its next 'data' listener starts it again
    }
    /// Ends a connection that waited too long: for a head, for a body, or for the next request.
    checkTime(now) {
        if (this.since === 0) { this.since = now; return; }
        const { headersTimeout, requestTimeout, keepAliveTimeout, keepAliveTimeoutBuffer } = this.server;
        const waited = now - this.since;
        if (this.req !== null) {
            if (requestTimeout > 0 && waited > requestTimeout) this.fail(408);
        } else if (this.res === null) {
            if (this.served && this.buffer === null) {
                if (keepAliveTimeout > 0 && waited > keepAliveTimeout + keepAliveTimeoutBuffer) this.socket.destroy();
            } else if (headersTimeout > 0 && waited > headersTimeout) {
                this.fail(408);
            }
        }
    }
}

/// http.Server on net.Server, https.Server on tls.Server.
function serverOn(Base) {
    const event = Base === require('node/net').Server ? 'connection' : 'secureConnection';
    return class Server extends Base {
        constructor(options, requestListener) {
            if (typeof options === 'function') { requestListener = options; options = {}; }
            options = Object.assign({ noDelay: true }, options, { allowHalfOpen: true });
            super(options);
            if (requestListener) this.on('request', requestListener);
            this.on(event, (socket) => {
                new Connection(this, socket);
                this._watch();
            });
            this.timeout = 0;
            this.keepAliveTimeout = options.keepAliveTimeout === undefined ? 5000 : options.keepAliveTimeout;
            this.keepAliveTimeoutBuffer = options.keepAliveTimeoutBuffer === undefined ? 1000 : options.keepAliveTimeoutBuffer;
            this.headersTimeout = options.headersTimeout === undefined ? 60000 : options.headersTimeout;
            this.requestTimeout = options.requestTimeout === undefined ? 300000 : options.requestTimeout;
            this.maxHeaderSize = options.maxHeaderSize;
            this.httpAllowHalfOpen = false;
            this.maxHeadersCount = null;
            this.maxRequestsPerSocket = 0;
            this._watchTimer = null;
        }
        /// Looks at the times of the connections while there are any.
        _watch() {
            if (this._watchTimer !== null) return;
            this._watchTimer = setTimeout(() => {
                this._watchTimer = null;
                const now = native.now();
                for (const socket of this._connections) if (socket[kConnection]) socket[kConnection].checkTime(now);
                if (this._connections.size > 0) this._watch();
            }, Math.min(this._options.connectionsCheckingInterval || 1000, 1000));
            this._watchTimer.unref();
        }
        close(cb) {
            this.closeIdleConnections();
            return super.close(cb);
        }
        closeAllConnections() {
            for (const socket of this._connections) if (socket[kConnection]) socket.destroy();
        }
        closeIdleConnections() {
            for (const socket of this._connections) {
                const c = socket[kConnection];
                if (c && c.served && c.res === null && c.req === null && c.buffer === null) socket.destroy();
            }
        }
        setTimeout(ms, cb) { this.timeout = ms; if (cb) this.on('timeout', cb); return this; }
    };
}

module.exports = { serverOn, headersObject };
