// Bun.serve (match-bun.md T13-03) on libhttp, attached to the runtime's loop. Static Response routes are answered in
// C++ without entering JavaScript; the rest come here as a Request.
'use strict';

const { Request, Response, Headers, requestFromServer } = require('web/fetch_types');
const { readAll, ReadableStream } = require('web/streams');
const nserve = native.serve;
const text = native.text;

/// A route key as a matcher: exact, with :params, or ending in a wildcard.
function compileRoute(path) {
    const names = [];
    let re = '';
    let wildcard = false;
    for (const part of path.split('/').slice(1)) {
        re += '/';
        if (part === '*') { re += '(.*)'; wildcard = true; names.push('*'); }
        else if (part.startsWith(':')) { re += '([^/]+)'; names.push(part.slice(1)); }
        else re += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    const params = names.length > 0;
    return { path, regexp: new RegExp('^' + (re || '/') + '$'), names, rank: wildcard ? 2 : params ? 1 : 0 };
}

function bodyBytesNow(response) {
    const b = response._bodyState;
    if (b && b._text !== null) return b._text;  // a string body goes to the native as it is
    if (!b || b.source === null) return null;
    if (b.source instanceof Uint8Array) return b.source;
    if (typeof b.source._bytes === 'function' && b.source.constructor.name !== 'BunFile') return b.source._bytes();
    return undefined;  // a stream or a file: not static
}

function flatHeaders(headers) {
    const out = [];
    for (const [k, v] of headers) out.push(k, v);
    return out;
}

/// Bun.serve's `tls`: key and cert as strings, Buffers, BunFiles or arrays of them; { cert, key, passphrase } as PEM
/// text, or null without tls. (An array of tls objects, for SNI, takes the first.)
function tlsOptions(tls) {
    if (Array.isArray(tls)) tls = tls[0];
    if (!tls || typeof tls !== 'object') return null;
    const pem = (v) => {
        if (v === undefined || v === null) return '';
        if (Array.isArray(v)) return v.map(pem).join('\n');
        if (typeof v === 'string') return v;
        if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8');
        if (typeof v === 'object' && typeof v.name === 'string') return require('node/fs').readFileSync(v.name, 'utf8');  // a BunFile
        throw new TypeError('tls.key and tls.cert must be strings, Buffers, BunFiles or arrays of them');
    };
    const cert = pem(tls.cert), key = pem(tls.key);
    if (!cert && !key) return null;
    if (!cert || !key) throw new TypeError('tls needs both a cert and a key');
    return { cert, key, passphrase: tls.passphrase === undefined ? '' : String(tls.passphrase) };
}

function serve(options) {
    if (!options || typeof options !== 'object') throw new TypeError('Bun.serve needs an options object');
    let { fetch: fetchHandler, routes, error: errorHandler, websocket } = options;
    if (typeof fetchHandler !== 'function' && !routes) throw new TypeError('Bun.serve needs a fetch handler or routes');
    const env = process.env;
    const port = options.port !== undefined ? Number(options.port) : env.BUN_PORT !== undefined ? Number(env.BUN_PORT) :
        env.PORT !== undefined ? Number(env.PORT) : env.NODE_PORT !== undefined ? Number(env.NODE_PORT) : 3000;
    const hostname = options.hostname || '0.0.0.0';
    // A unix domain socket: its path is where libhttp listens (sys::resolveListenAddress takes a path).
    const unixPath = options.unix ? require('node/path').resolve(String(options.unix)) : null;
    // As Bun: a file left at the path (a socket from an earlier run) is replaced.
    // As Bun 1.4: a path that exists is in use, whatever is there (no file is taken away to listen).
    if (unixPath && require('node/fs').existsSync(unixPath)) {
        const e = new Error(`EADDRINUSE: address already in use, listen '${unixPath}'`);
        e.code = 'EADDRINUSE';
        e.path = unixPath;
        e.syscall = 'listen';
        e.errno = -98;
        throw e;
    }
    const tls = tlsOptions(options.tls);
    const scheme = tls ? 'https' : 'http';
    let compiled = [];
    let pageServer = null;  // the HTML routes' pages and files (bun/html_bundle), once there is one
    let pending = 0;
    let stopped = false;

    const server = {
        get port() { return boundPort; },
        get hostname() { return hostname === '0.0.0.0' ? 'localhost' : hostname; },
        get url() { return new URL(`${scheme}://${server.hostname}:${boundPort}/`); },
        get development() { return !!options.development; },
        get pendingRequests() { return pending; },
        get pendingWebSockets() { return sockets.size; },
        get id() { return options.id === undefined ? '' : String(options.id); },
        stop(closeActive) {
            if (stopped) return Promise.resolve();
            stopped = true;
            nserve.stop(id);
            if (unixPath) { try { require('node/fs').unlinkSync(unixPath); } catch {} }
            return Promise.resolve();
        },
        reload(newOptions) {
            if (newOptions.fetch) fetchHandler = newOptions.fetch;
            if (newOptions.error) errorHandler = newOptions.error;
            if (newOptions.routes) setRoutes(newOptions.routes);
            return server;
        },
        ref() { nserve.ref(id, true); },
        unref() { nserve.ref(id, false); },
        requestIP(request) {
            if (request && request._ip === undefined) request._ip = nserve.remoteAddress(request._id);  // null once answered
            const a = request && request._ip;
            if (!a) return null;
            const colon = a.lastIndexOf(':');
            const address = colon > 0 ? a.slice(0, colon).replace(/^\[|\]$/g, '') : a;
            return { address, port: colon > 0 ? Number(a.slice(colon + 1)) : 0, family: address.includes(':') ? 'IPv6' : 'IPv4' };
        },
        timeout() {},
        // Only while the fetch handler runs for an upgrade request, and at once (not after an await).
        upgrade(request, opts) {
            if (!upgrading || upgrading.request !== request || upgrading.result) return false;
            upgrading.result = opts || {};
            return true;
        },
        publish(topic, data, compress) { return publish(topic, data, null); },
        subscriberCount(topic) { const t = topics.get(String(topic)); return t ? t.size : 0; },
        [Symbol.dispose]() { server.stop(true); },
    };

    // A handler that returns a Response at once is answered at once, without a promise; one that returns a promise
    // is answered when it settles.
    function answer(requestId, request, handler, params) {
        let response;
        try {
            if (params) request.params = params;
            response = handler(request, server);
        } catch (e) {
            failure(e).then((r) => send(requestId, r));
            return;
        }
        if (response instanceof Response) {
            send(requestId, response);
            return;
        }
        Promise.resolve(response).then((r) => settled(requestId, r), (e) => failure(e).then((x) => send(requestId, x)));
    }
    function settled(requestId, response) {
        if (response === undefined && websocket) return send(requestId, new Response(null, { status: 200 }));
        if (!(response instanceof Response)) {
            const e = new TypeError(`Expected a Response object, but received '${response === null ? 'null' : typeof response}'`);
            return failure(e).then((r) => send(requestId, r));
        }
        return send(requestId, response);
    }

    async function failure(e) {
        if (typeof errorHandler === 'function') {
            try {
                const r = await errorHandler(e);
                if (r instanceof Response) return r;
            } catch (e2) {
                e = e2;
            }
        }
        if (!(typeof errorHandler === 'function')) console.error(e);
        if (options.development) {
            const { formatError } = require('internal/inspect');
            return new Response(formatError(e), { status: 500, headers: { 'content-type': 'text/plain;charset=utf-8' } });
        }
        return new Response('Something went wrong!', { status: 500 });
    }

    function send(requestId, response) {
        const body = bodyBytesNow(response);
        if (body === undefined) {
            // A stream or a file: its bytes first.
            return readAll(response.body).then((b) => respond(requestId, response, b), (e) => respond(requestId, response, text.encodeUtf8(String(e))));
        }
        respond(requestId, response, body);
    }
    function respond(requestId, response, body) {
        let headers;
        // A response that fetch made keeps its header lines until they are read: they are read here, to pass them on.
        if (response._headers === null && response._rawHeaders !== null) response.headers;
        if (response._headers === null) {
            // Headers nobody asked for: only the body's type (a string's is Bun's text/plain on the wire), as a string.
            headers = response._bodyType ? response._bodyType : response._textBody ? true : null;  // true: text/plain;charset=utf-8
        } else {
            headers = flatHeaders(response._headers);
            // A string body has no content-type in its headers; Bun sends one.
            if (response._textBody && !response._headers.has('content-type')) headers.push('content-type', 'text/plain;charset=utf-8');
        }
        pending--;
        nserve.respond(requestId, response._status || 200, headers, body);
    }

    function makeRequest(method, target, headers, body, address) {
        let host = 'localhost';
        for (let i = 0; i < headers.length; i += 2) {
            if (headers[i].length === 4 && headers[i].toLowerCase() === 'host') { host = headers[i + 1]; break; }
        }
        const request = requestFromServer(`${scheme}://${host}${target}`, method, headers,
            body === null || method === 'GET' || method === 'HEAD' ? null : body);
        request._ip = address;
        return request;
    }

    function onRequest(requestId, method, target, head, body) {
        pending++;
        if (stashed !== null && stashed.method === method && stashed.target === target) {
            // The fetch handler ran already for this upgrade request and did not upgrade: its answer is sent as it is.
            const s = stashed;
            stashed = null;
            answer(requestId, s.request, () => s.value, s.params);
            return;
        }
        stashed = null;
        // (The request's number: `server.requestIP` asks the native for the address with it.)
        const request = requestFromServer(null, method, head, body === null || method === 'GET' || method === 'HEAD' ? null : body, scheme, target, requestId);
        if (pageServer !== null) {
            // The scripts, stylesheets and assets of the HTML routes, and the development reload poll.
            const q = target.indexOf('?');
            const file = pageServer.file(q < 0 ? target : target.slice(0, q), q < 0 ? '' : target.slice(q + 1));
            if (file !== null) {
                answer(requestId, request, () => file, null);
                return;
            }
        }
        const path = compiled.length ? target.split('?')[0] : '';
        for (let k = 0; k < compiled.length; k++) {  // (no iterator made for each request)
            const r = compiled[k];
            const m = r.regexp.exec(path);
            if (!m) continue;
            let handler = r.value;
            if (handler && typeof handler === 'object' && !(handler instanceof Response)) handler = handler[method] || (method === 'HEAD' ? handler.GET : undefined);
            if (handler === undefined || handler === false) continue;
            const params = {};
            r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
            if (handler instanceof Response) {
                const fixed = handler;
                answer(requestId, request, () => fixed.clone(), params);
            } else {
                answer(requestId, request, handler, params);
            }
            return;
        }
        if (typeof fetchHandler === 'function') answer(requestId, request, fetchHandler, null);
        else send(requestId, new Response(null, { status: 404 }));
    }

    // ---- WebSockets: server.upgrade in the fetch handler, then the `websocket` handlers ----
    let upgrading = null;  // { request, result } while the fetch handler runs for an upgrade request
    let stashed = null;    // what that handler gave when it did not upgrade: onRequest sends it next
    const sockets = new Map();  // socket id -> ServerWebSocket
    const topics = new Map();   // topic -> Set of ServerWebSocket
    let nextSocket = 1;

    function onUpgrade(method, target, headers, address) {
        const request = makeRequest(method, target, headers, null, address);
        const path = target.split('?')[0];
        let handler = fetchHandler, params = null;
        for (const r of compiled) {
            const m = r.regexp.exec(path);
            if (!m) continue;
            let h = r.value;
            if (h && typeof h === 'object' && !(h instanceof Response)) h = h[method];
            if (typeof h !== 'function') continue;
            handler = h;
            params = {};
            r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
            request.params = params;
            break;
        }
        if (typeof handler !== 'function') return 0;
        upgrading = { request, result: null };
        let value;
        try {
            value = handler(request, server);
        } catch (e) {
            value = Promise.reject(e);
        }
        const result = upgrading.result;
        upgrading = null;
        if (result) {
            if (value && typeof value.then === 'function') value.then(undefined, (e) => console.error(e));
            const ws = new ServerWebSocket(nextSocket++, result.data, address);
            sockets.set(ws._id, ws);
            return ws._id;
        }
        stashed = { method, target, value, request, params };
        return 0;
    }

    function hook(name, ws, ...args) {
        const f = websocket && websocket[name];
        if (typeof f !== 'function') return;
        try {
            const r = f.call(websocket, ws, ...args);
            if (r && typeof r.then === 'function') r.then(undefined, (e) => console.error(e));
        } catch (e) {
            console.error(e);
        }
    }

    function publish(topic, data, except) {
        const set = topics.get(String(topic));
        if (!set) return 0;
        let sent = 0;
        for (const ws of set) if (ws !== except) sent += ws.send(data);
        return sent;
    }

    class ServerWebSocket {
        constructor(id, data, address) {
            this._id = id;
            this.data = data;
            this._address = address;
            this.readyState = 1;
            this.binaryType = 'nodebuffer';
            this._topics = null;
        }
        get remoteAddress() {
            const a = this._address, colon = a.lastIndexOf(':');
            return (colon > 0 ? a.slice(0, colon) : a).replace(/^\[|\]$/g, '');
        }
        send(data, compress) {
            if (this.readyState !== 1) return 0;
            if (typeof data === 'string') return nserve.wsSend(this._id, data, false);
            if (data instanceof ArrayBuffer) data = new Uint8Array(data);
            else if (ArrayBuffer.isView(data)) data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            else data = String(data);
            return nserve.wsSend(this._id, data, typeof data !== 'string');
        }
        sendText(data) { return this.send(String(data)); }
        sendBinary(data) { return this.send(typeof data === 'string' ? Buffer.from(data) : data); }
        close(code, reason) {
            if (this.readyState !== 1) return;
            this.readyState = 2;
            nserve.wsClose(this._id, code === undefined ? 1000 : code, reason === undefined ? '' : String(reason));
        }
        terminate() { this.close(1006); }
        ping() { return 0; }
        pong() { return 0; }
        cork(callback) { return callback(this); }
        getBufferedAmount() { return 0; }
        subscribe(topic) {
            topic = String(topic);
            if (!this._topics) this._topics = new Set();
            this._topics.add(topic);
            let set = topics.get(topic);
            if (!set) topics.set(topic, (set = new Set()));
            set.add(this);
        }
        unsubscribe(topic) {
            topic = String(topic);
            if (this._topics) this._topics.delete(topic);
            const set = topics.get(topic);
            if (set) { set.delete(this); if (!set.size) topics.delete(topic); }
        }
        isSubscribed(topic) { return !!this._topics && this._topics.has(String(topic)); }
        get subscriptions() { return this._topics ? [...this._topics] : []; }
        publish(topic, data) { return publish(topic, data, websocket && websocket.publishToSelf ? null : this); }
        publishText(topic, data) { return this.publish(topic, String(data)); }
        publishBinary(topic, data) { return this.publish(topic, data); }
    }

    const wsHooks = websocket ? {
        upgrade: onUpgrade,
        open(socketId) { const ws = sockets.get(socketId); if (ws) hook('open', ws); },
        message(socketId, data, binary) {
            const ws = sockets.get(socketId);
            if (!ws) return;
            if (binary) {
                data = ws.binaryType === 'arraybuffer' ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
                    : ws.binaryType === 'uint8array' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
            }
            // As hook('message', ws, data), without the rest arguments: this runs for every message.
            const f = websocket.message;
            if (typeof f !== 'function') return;
            try {
                const r = f.call(websocket, ws, data);
                if (r && typeof r.then === 'function') r.then(undefined, (e) => console.error(e));
            } catch (e) {
                console.error(e);
            }
        },
        close(socketId, code, reason) {
            const ws = sockets.get(socketId);
            if (!ws) return;
            sockets.delete(socketId);
            ws.readyState = 3;
            if (ws._topics) for (const t of [...ws._topics]) ws.unsubscribe(t);
            hook('close', ws, code, reason);
        },
    } : undefined;

    const [id, boundPort] = nserve.listen({
        lazyHead: true,
        hostname: unixPath || hostname, port: unixPath ? 0 : port, reusePort: !!options.reusePort, maxRequestBodySize: options.maxRequestBodySize,
        idleTimeout: options.idleTimeout, tls,
        websocket: websocket ? { maxPayloadLength: websocket.maxPayloadLength, idleTimeout: websocket.idleTimeout } : undefined,
    }, onRequest, wsHooks);

    function setRoutes(r) {
        compiled = [];
        const statics = [];  // method, path, status, headers, body: answered by the server itself
        if (r) addRoutes(r, statics);
        nserve.staticRoutes(id, statics);
        compiled.sort((a, b) => a.rank - b.rank);
    }
    /// A static Response's headers; a string body has Bun 1.4's type, as a handler's response has.
    function staticHeaders(response) {
        const flat = flatHeaders(response.headers);
        if (response._textBody && !response.headers.has('content-type')) flat.push('content-type', 'text/plain;charset=utf-8');
        return flat;
    }
    function addRoutes(r, statics) {
        for (const path of Object.keys(r)) {
            let value = r[path];
            if (value && value[Symbol.toStringTag] === 'HTMLBundle') {
                // An HTML import: the page, built for the browser (bun/html_bundle).
                if (pageServer === null) {
                    const { PageServer } = require('bun/html_bundle');
                    pageServer = new PageServer(options.development !== undefined ? Boolean(options.development) : process.env.NODE_ENV !== 'production');
                }
                const bundle = value;
                pageServer.add(bundle);
                value = () => pageServer.respond(bundle);
            }
            const c = compileRoute(path);
            c.value = value;
            compiled.push(c);
            // A static Response at a plain path: answered by the server itself.
            if (value instanceof Response && c.rank === 0) {
                const bytes = bodyBytesNow(value);
                if (bytes !== undefined) statics.push('*', path, value.status, staticHeaders(value), bytes);
            } else if (value && typeof value === 'object' && !(value instanceof Response) && c.rank === 0) {
                for (const m of Object.keys(value)) {
                    if (value[m] instanceof Response) {
                        const bytes = bodyBytesNow(value[m]);
                        if (bytes !== undefined) statics.push(m, path, value[m].status, staticHeaders(value[m]), bytes);
                    }
                }
            }
        }
    }
    setRoutes(routes);
    return server;
}

module.exports = { serve };
void ReadableStream; void Headers;
