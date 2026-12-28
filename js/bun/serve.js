// Bun.serve (match-bun.md T13-03) on libhttp, attached to the runtime's loop. Static Response routes are answered in
// C++ without entering JavaScript; the rest come here as a Request.
'use strict';

const { Blob, Request, Response, Headers, requestFromServer } = require('web/fetch_types');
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
    for (const [k, v] of headers) if (k !== 'transfer-encoding') out.push(k, v);  // (the server frames the body itself)
    return out;
}

/// One range of `bytes` in a Range header, as [start, end) of a file of `size` bytes; false when the file does not have it,
/// null when the header asks for something else (several ranges, another unit): the whole file then.
function rangeOf(header, size) {
    const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
    if (m === null || (m[1] === '' && m[2] === '')) return null;
    if (m[1] === '') return Number(m[2]) === 0 || size === 0 ? false : [Math.max(0, size - Number(m[2])), size];
    const first = Number(m[1]), last = m[2] === '' ? Infinity : Number(m[2]);
    if (last < first) return null;
    return first >= size ? false : [first, Math.min(last + 1, size)];
}
/// Whether an If-Range header (null: none) names the file as it is: its strong ETag, or the exact date of its last change.
function fresh(header, etag, modified) {
    if (header === null) return true;
    header = header.trim();
    if (header.startsWith('"')) return header === etag;
    return modified !== null && !header.startsWith('W/') && Date.parse(header) === Date.parse(modified);
}

/// A chunk of a body's stream as bytes.
function chunkBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (typeof value === 'string') return text.encodeUtf8(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw Object.assign(new TypeError('write() expects a string, ArrayBufferView, or ArrayBuffer'), { code: 'ERR_INVALID_ARG_TYPE' });
}
function joined(chunks) {
    if (chunks.length === 1) return chunks[0];
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}

/// Bun.serve's `tls` as the settings of the native side, or null without tls. Of an array of tls objects the first is the
/// one for the clients whose name (SNI) no other has.
function tlsOptions(tls) {
    if (!tls) return null;
    const { bunSettings, checkKeys, kVerify } = require('internal/tls_options');
    const list = (Array.isArray(tls) ? tls : [tls]).map((one) => {
        if (!one || typeof one !== 'object') return null;
        const s = bunSettings(one);
        if (s.cert === '' && s.key === '') return null;
        if (s.cert === '' || s.key === '') throw new TypeError('tls needs both a cert and a key');
        checkKeys(s);
        const accept = one.rejectUnauthorized === false || (one.rejectUnauthorized === undefined && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0');
        s.verify = one.requestCert !== true ? kVerify.none : accept ? kVerify.report : kVerify.require;
        return s;
    });
    if (list.length === 0 || list[0] === null) return null;
    if (list.length > 1 && !list.every((s) => s !== null && s.serverName)) throw require('internal/errors').makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'SNI tls object must have a serverName');
    return { ...list[0], names: list.length > 1 ? list : undefined };
}

/// Requests whose client may go away: number -> { controller, request, drained, gone }. An entry is made when `signal` is
/// read, or when the body of the answer is a stream; it goes when the answer is complete.
const watched = new Map();
nserve.onStream((requestId, closed) => {
    const w = watched.get(requestId);
    if (w === undefined) return;
    if (closed) {
        const reason = new (require('web/events').DOMException)('The connection was closed.', 'AbortError');
        w.closed = reason;
        if (w.controller !== null) w.controller.abort(reason);
        if (w.gone !== null) w.gone(reason);
        if (w.gone === null) watched.delete(requestId);  // (its handler still works: nobody hears its answer)
    }
    if (w.drained !== null) { const go = w.drained; w.drained = null; go(); }
});
function watchedFor(requestId) {
    let w = watched.get(requestId);
    if (w === undefined) watched.set(requestId, (w = { controller: null, gone: null, drained: null, closed: null }));
    return w;
}
Object.defineProperty(Request.prototype, '_served', { value(request, controller) {
    if (nserve.watch(request._id)) watchedFor(request._id).controller = controller;
}, configurable: true });

function serve(options) {
    if (!options || typeof options !== 'object') throw new TypeError('Bun.serve needs an options object');
    let { fetch: fetchHandler, routes, error: errorHandler, websocket } = options;
    if (typeof fetchHandler !== 'function' && !routes) throw new TypeError('Bun.serve needs a fetch handler or routes');
    const env = process.env;
    const port = options.port !== undefined ? Number(options.port) : internal.port !== undefined ? internal.port : env.BUN_PORT !== undefined ? Number(env.BUN_PORT) :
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
    let stopping = null, ended = null;  // stop()'s promise while the open connections go on, and what settles it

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
            if (closeActive) {
                stopped = true;
                for (const ws of [...sockets.values()]) ws.close(1001);
                nserve.stop(id);
            } else if (stopping === null) {
                // No connection is taken from now on; it is over when the open ones have ended.
                stopping = new Promise((resolve) => { nserve.drain(id, () => { if (!stopped) { stopped = true; nserve.stop(id); } resolve(); }); ended = resolve; });
            }
            if (unixPath) { try { require('node/fs').unlinkSync(unixPath); } catch {} }
            if (!closeActive) return stopping;
            if (ended !== null) ended();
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
        /// Seconds without traffic after which a streamed answer is cut; 0: never.
        timeout(request, seconds) {
            if (!(request instanceof Request) || request._id === undefined) return;
            request._timeout = Math.max(0, Number(seconds) | 0);
            nserve.streamTimeout(request._id, request._timeout);
        },
        // Only while the fetch handler runs for an upgrade request, and at once (not after an await).
        upgrade(request, opts) {
            if (!upgrading || upgrading.request !== request || upgrading.result) return false;
            upgrading.result = opts || {};
            return true;
        },
        publish(topic, data, compress) {
            if (arguments.length < 2) throw new TypeError('Missing argument');
            return publish(topic, data, null);
        },
        subscriberCount(topic) { const t = topics.get(String(topic)); return t ? t.size : 0; },
        [Symbol.dispose]() { server.stop(true); },
    };

    // A handler that returns a Response at once is answered at once, without a promise; one that returns a promise
    // is answered when it settles.
    function answer(requestId, request, handler) {
        let response;
        try {
            response = handler(request, server);
        } catch (e) {
            failure(e).then((r) => send(requestId, r));
            return;
        }
        if (response instanceof Response) {
            send(requestId, response, request);
            return;
        }
        Promise.resolve(response).then((r) => settled(requestId, r, request), (e) => failure(e).then((x) => send(requestId, x)));
    }
    function settled(requestId, response, request) {
        if (response === undefined && websocket) return send(requestId, new Response(null, { status: 200 }));
        if (!(response instanceof Response)) {
            const e = new TypeError(`Expected a Response object, but received '${response === null ? 'null' : typeof response}'`);
            return failure(e).then((r) => send(requestId, r));
        }
        return send(requestId, response, request);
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

    function send(requestId, response, request) {
        const body = bodyBytesNow(response);
        if (body !== undefined) { respond(requestId, response, body, request); return; }
        const source = response._bodyState.source;
        if (source instanceof Blob) return sendFile(requestId, response, request, source);
        return sendStream(requestId, response, request);
    }

    /// The body is a Bun.file: whole, or the part that a Range header asks for. `response._route`: the file is a route's
    /// value, which also has a Last-Modified and answers If-Modified-Since.
    async function sendFile(requestId, response, request, file) {
        let status = response._status || 200, headers;
        const reply = (body) => {
            pending--;
            if (watched.size !== 0) watched.delete(requestId);
            nserve.respond(requestId, status, headers, body);
        };
        let start = file._start, end, whole;
        try {
            const st = await file.stat();
            if (st.isDirectory()) throw Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' });
            whole = st.isFile() ? st.size : null;  // (null: a device or a pipe has no length to go by)
            end = whole === null ? null : Math.min(file._end, whole);
            headers = headersOf(response, request);
            if (!Array.isArray(headers)) headers = headers === null ? [] : ['content-type', headers === true ? 'text/plain;charset=utf-8' : headers];
            const given = (name) => { const i = headers.findIndex((h, k) => k % 2 === 0 && h.toLowerCase() === name); return i < 0 ? null : headers[i + 1]; };
            // As Bun: a file that a browser would save, not show, is given its name.
            if (file._path !== null && given('content-disposition') === null && !/^(text|image|audio|video|font)\/|^application\/(json|wasm|javascript)\b/i.test(given('content-type') || '')) {
                const name = file._path.slice(file._path.lastIndexOf('/') + 1);
                if (/^[ !#-[\]-~]+$/.test(name)) headers.push('content-disposition', `filename="${name}"`);
            }
            const modified = Math.floor(st.mtimeMs / 1000) * 1000;
            if (response._route) headers.push('last-modified', new Date(modified).toUTCString());
            const reads = request !== undefined && (request._method === 'GET' || request._method === 'HEAD');
            if (response._route && reads && status === 200 && request.headers.get('if-none-match') === null) {
                const since = Date.parse(request.headers.get('if-modified-since') || '');
                if (modified <= since) { status = 304; reply(null); return; }
            }
            if (whole !== null && status === 200 && given('content-range') === null) {
                if (start !== 0 || end !== whole) {
                    status = 206;
                    headers.push('content-range', `bytes ${start}-${Math.max(start, end) - 1}/*`);
                } else if (reads && request._method === 'GET') {
                    const wanted = request.headers.get('range');
                    const range = wanted === null || !fresh(request.headers.get('if-range'), given('etag'), given('last-modified')) ? null : rangeOf(wanted, whole);
                    if (range !== null) {
                        headers.push('accept-ranges', 'bytes');
                        if (range === false) {
                            status = 416;
                            headers.push('content-range', `bytes */${whole}`);
                            reply(null);
                            return;
                        }
                        status = 206;
                        [start, end] = range;
                        headers.push('content-range', `bytes ${start}-${end - 1}/${whole}`);
                    }
                }
            }
            if (request !== undefined && request._method === 'HEAD') {
                if (whole !== null && given('content-length') === null) headers.push('content-length', String(Math.max(0, end - start)));
                reply(null);
                return;
            }
        } catch (e) {
            return send(requestId, await failure(e), request);
        }
        const part = end === null ? file : new file.constructor(file._path === null ? file._fd : file._path, undefined, start, end);
        if (end === null || end - start > 1024 * 1024) {
            // A large one goes out as it is read.
            if (end !== null) headers.push('content-length', String(end - start));
            const pairs = [];
            for (let i = 0; i < headers.length; i += 2) pairs.push([headers[i], headers[i + 1]]);
            return sendStream(requestId, new Response(part.stream(), { status, headers: pairs }), request);
        }
        let bytes;
        try { bytes = await require('web/streams').readAll(part.stream()); } catch (e) { return send(requestId, await failure(e), request); }
        reply(bytes);
    }

    /// The body is a stream. One that ends before this turn does is sent whole, with its length; of another the head goes
    /// out now, and each chunk as it comes. A stream that fails cuts the connection.
    async function sendStream(requestId, response, request) {
        const w = watchedFor(requestId);
        let reader = null, open = false, counted = false;
        const failed = (e) => {
            console.error(e);
            if (open) nserve.streamEnd(requestId, true);
            else nserve.respondStream(requestId, 500, null, undefined, true);
        };
        w.gone = (reason) => { if (reader !== null) reader.cancel(reason).catch(() => {}); };
        try {
            reader = response.body.getReader();
            if (w.closed !== null) { w.gone(w.closed); return; }
            const bodyless = (request !== undefined && request._method === 'HEAD') || response._status === 204 || response._status === 304;
            let next = null;
            const chunks = [];
            if (!bodyless) {
                let turn = true;
                const over = new Promise((resolve) => setImmediate(() => { turn = false; resolve(null); }));
                for (;;) {
                    next = reader.read();
                    const r = await Promise.race([next, over]);
                    if (r === null) break;  // `next` is still to come
                    if (r.done) {
                        counted = true;
                        respond(requestId, response, joined(chunks), request);
                        return;
                    }
                    chunks.push(chunkBytes(r.value));
                    next = null;
                    if (!turn) break;
                }
                if (w.closed !== null) return;
            }
            const headers = headersOf(response, request) || [];
            open = nserve.respondStream(requestId, response._status || 200, headers, request === undefined ? undefined : request._timeout);
            if (bodyless || !open) { reader.cancel().catch(() => {}); return; }
            if (chunks.length && !(await written(joined(chunks)))) return;
            for (;;) {
                const r = await (next === null ? reader.read() : next);
                next = null;
                if (w.closed !== null) return;
                if (r.done) break;
                if (!(await written(chunkBytes(r.value)))) return;
            }
            nserve.streamEnd(requestId, false);
        } catch (e) {
            if (w.closed === null) failed(e);
        } finally {
            watched.delete(requestId);
            if (!counted) pending--;
        }
        /// False when the client is gone.
        async function written(bytes) {
            if (bytes.length === 0) return true;
            const wait = nserve.streamWrite(requestId, bytes);
            if (wait === 1 && w.closed === null) await new Promise((resolve) => { w.drained = resolve; });
            return wait >= 0 && w.closed === null;
        }
    }

    /// The headers of an answer as the native takes them, with the cookies that its handler changed.
    function headersOf(response, request) {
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
        const cookies = request !== undefined && request._cookies ? request._cookies.toSetCookieHeaders() : [];
        if (cookies.length !== 0) {
            if (!Array.isArray(headers)) headers = headers === null ? [] : ['content-type', headers === true ? 'text/plain;charset=utf-8' : headers];
            for (const cookie of cookies) headers.push('set-cookie', cookie);
        }
        return headers;
    }
    function respond(requestId, response, body, request) {
        pending--;
        if (watched.size !== 0) watched.delete(requestId);
        nserve.respond(requestId, response._status || 200, headersOf(response, request), body);
    }

    function makeRequest(method, target, headers, body, address, params) {
        let host = 'localhost';
        for (let i = 0; i < headers.length; i += 2) {
            if (headers[i].length === 4 && headers[i].toLowerCase() === 'host') { host = headers[i + 1]; break; }
        }
        const request = requestFromServer(`${scheme}://${host}${target}`, method, headers,
            body === null || method === 'GET' || method === 'HEAD' ? null : body, undefined, undefined, undefined, params);
        request._ip = address;
        return request;
    }

    function onRequest(requestId, method, target, head, body) {
        pending++;
        if (stashed !== null && stashed.method === method && stashed.target === target) {
            // The fetch handler ran already for this upgrade request and did not upgrade: its answer is sent as it is.
            const s = stashed;
            stashed = null;
            answer(requestId, s.request, () => s.value);
            return;
        }
        stashed = null;
        // (The request's number: `server.requestIP` asks the native for the address with it.)
        const made = (params) => requestFromServer(null, method, head, body === null || method === 'GET' || method === 'HEAD' ? null : body, scheme, target, requestId, params);
        if (pageServer !== null) {
            // The scripts, stylesheets and assets of the HTML routes, and the development reload poll.
            const q = target.indexOf('?');
            const file = pageServer.file(q < 0 ? target : target.slice(0, q), q < 0 ? '' : target.slice(q + 1));
            if (file !== null) {
                answer(requestId, made(), () => file);
                return;
            }
        }
        const path = compiled.length ? target.split('?')[0] : '';
        for (let k = 0; k < compiled.length; k++) {  // (no iterator made for each request)
            const r = compiled[k];
            const m = r.regexp.exec(path);
            if (!m) continue;
            let handler = r.value;
            if (handler && typeof handler === 'object' && !(handler instanceof Response) && !(handler instanceof Blob)) handler = handler[method] || (method === 'HEAD' ? handler.GET : undefined);
            if (handler === undefined || handler === false) continue;
            // A file as a route: one that does not exist leaves the request to what comes next.
            const isFile = handler instanceof Blob;
            if (isFile && handler.size === 0 && native.fs.kind(handler._path) === 0) continue;
            const params = {};
            r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
            if (isFile || handler instanceof Response) {
                const fixed = isFile ? new Response(handler) : handler.clone();
                fixed._route = true;
                answer(requestId, made(), () => fixed);
            } else {
                answer(requestId, made(params), handler);
            }
            return;
        }
        if (typeof fetchHandler === 'function') answer(requestId, made(), fetchHandler);
        else send(requestId, new Response(null, { status: 404 }));
    }

    // ---- WebSockets: server.upgrade in the fetch handler, then the `websocket` handlers ----
    let upgrading = null;  // { request, result } while the fetch handler runs for an upgrade request
    let stashed = null;    // what that handler gave when it did not upgrade: onRequest sends it next
    const sockets = new Map();  // socket id -> ServerWebSocket
    const topics = new Map();   // topic -> Set of ServerWebSocket
    let nextSocket = 1;

    function onUpgrade(method, target, headers, address) {
        const path = target.split('?')[0];
        let handler = fetchHandler, params;
        for (const r of compiled) {
            const m = r.regexp.exec(path);
            if (!m) continue;
            let h = r.value;
            if (h && typeof h === 'object' && !(h instanceof Response)) h = h[method];
            if (typeof h !== 'function') continue;
            handler = h;
            params = {};
            r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
            break;
        }
        if (typeof handler !== 'function') return 0;
        const request = makeRequest(method, target, headers, null, address, params);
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
        stashed = { method, target, value, request };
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
        // As Bun: the size of the message, once, whoever gets it.
        let sent = 0;
        for (const ws of set) if (ws !== except) sent = ws.send(data) || sent;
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
            if (arguments.length === 0) throw new Error('send requires at least 1 argument');
            if (this.readyState !== 1) return 0;
            if (typeof data === 'string') return nserve.wsSend(this._id, data, false);
            if (data instanceof ArrayBuffer) data = new Uint8Array(data);
            else if (ArrayBuffer.isView(data)) data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            else data = String(data);
            return nserve.wsSend(this._id, data, typeof data !== 'string');
        }
        sendText(data) {
            if (typeof data !== 'string') throw new Error('sendText expects a string');
            return this.send(data);
        }
        sendBinary(data) {
            if (data instanceof Blob) data = data._bytes();
            if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new Error('sendBinary expects a Blob or BufferSource');
            return this.send(data);
        }
        close(code, reason) {
            if (this.readyState !== 1) return;
            this.readyState = 2;
            nserve.wsClose(this._id, code === undefined ? 1000 : code, reason === undefined ? '' : String(reason));
        }
        terminate() {
            if (this.readyState === 3) return;
            nserve.wsControl(this._id, 4);
        }
        ping(data) { return this._control(2, 'ping', data); }
        pong(data) { return this._control(3, 'pong', data); }
        _control(what, name, data) {
            const bytes = require('web/websocket').controlPayload(name, data);
            return this.readyState === 1 ? nserve.wsControl(this._id, what, bytes) : 0;
        }
        /// No message arrives until resume(), and the peer is held back.
        pause() { if (this.readyState === 1) { this._paused = true; nserve.wsControl(this._id, 0); } }
        resume() { if (this.readyState === 1) { this._paused = false; nserve.wsControl(this._id, 1); } }
        get isPaused() { return this._paused === true; }
        cork(callback) { return callback(this); }
        getBufferedAmount() { return this.readyState === 3 ? 0 : nserve.wsControl(this._id, 5); }
        subscribe(topic) {
            topic = String(topic);
            if (!this._topics) this._topics = new Set();
            this._topics.add(topic);
            let set = topics.get(topic);
            if (!set) topics.set(topic, (set = new Set()));
            set.add(this);
            return true;
        }
        unsubscribe(topic) {
            topic = String(topic);
            const had = this._topics !== null && this._topics.delete(topic);
            const set = topics.get(topic);
            if (set) { set.delete(this); if (!set.size) topics.delete(topic); }
            return had;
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
        drain(socketId) { const ws = sockets.get(socketId); if (ws) hook('drain', ws); },
        control(socketId, data, pong) {
            const ws = sockets.get(socketId);
            if (ws) hook(pong ? 'pong' : 'ping', ws, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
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
        hostname: unixPath || hostname, port: unixPath ? 0 : port, reusePort: !!options.reusePort, maxRequestBodySize: options.maxRequestBodySize,
        idleTimeout: options.idleTimeout, http2: options.http2 === true, tls,
        websocket: websocket ? {
            maxPayloadLength: websocket.maxPayloadLength, idleTimeout: websocket.idleTimeout, sendPings: websocket.sendPings,
            backpressureLimit: websocket.backpressureLimit, closeOnBackpressureLimit: websocket.closeOnBackpressureLimit,
        } : undefined,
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
void Headers;
