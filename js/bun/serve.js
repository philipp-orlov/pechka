// Bun.serve (match-bun.md T13-03) on libhttp, attached to the runtime's loop. Static Response routes are answered in
// C++ without entering JavaScript; the rest come here as a Request.
'use strict';

const { Request, Response, Headers, kBody, requestFromServer } = require('web/fetch_types');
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
    const b = response[kBody];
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

function serve(options) {
    if (!options || typeof options !== 'object') throw new TypeError('Bun.serve needs an options object');
    let { fetch: fetchHandler, routes, error: errorHandler, websocket } = options;
    if (typeof fetchHandler !== 'function' && !routes) throw new TypeError('Bun.serve needs a fetch handler or routes');
    const env = process.env;
    const port = options.port !== undefined ? Number(options.port) : env.BUN_PORT !== undefined ? Number(env.BUN_PORT) :
        env.PORT !== undefined ? Number(env.PORT) : env.NODE_PORT !== undefined ? Number(env.NODE_PORT) : 3000;
    const hostname = options.hostname || '0.0.0.0';
    if (options.unix) throw require('internal/errors').notImplemented('Bun.serve on a unix socket');
    if (options.tls) throw require('internal/errors').notImplemented('Bun.serve with tls');
    let compiled = [];
    let pending = 0;
    let stopped = false;

    const server = {
        get port() { return boundPort; },
        get hostname() { return hostname === '0.0.0.0' ? 'localhost' : hostname; },
        get url() { return new URL(`http://${server.hostname}:${boundPort}/`); },
        get development() { return !!options.development; },
        get pendingRequests() { return pending; },
        get pendingWebSockets() { return 0; },
        get id() { return options.id === undefined ? '' : String(options.id); },
        stop(closeActive) {
            if (stopped) return Promise.resolve();
            stopped = true;
            nserve.stop(id);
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
            const a = request && request._ip;
            if (!a) return null;
            const colon = a.lastIndexOf(':');
            const address = colon > 0 ? a.slice(0, colon).replace(/^\[|\]$/g, '') : a;
            return { address, port: colon > 0 ? Number(a.slice(colon + 1)) : 0, family: address.includes(':') ? 'IPv6' : 'IPv4' };
        },
        timeout() {},
        upgrade() { return false; },
        publish() { return 0; },
        subscriberCount() { return 0; },
        [Symbol.dispose]() { server.stop(true); },
    };

    async function answer(requestId, request, handler, params) {
        let response;
        try {
            if (params) request.params = params;
            response = await handler(request, server);
            if (response === undefined && websocket) return send(requestId, new Response(null, { status: 200 }));
            if (!(response instanceof Response)) {
                throw new TypeError(`Expected a Response object, but received '${response === null ? 'null' : typeof response}'`);
            }
        } catch (e) {
            response = await failure(e);
        }
        await send(requestId, response);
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

    async function send(requestId, response) {
        let body = bodyBytesNow(response);
        if (body === undefined) {
            try { body = await readAll(response.body); } catch (e) { body = text.encodeUtf8(String(e)); }
        }
        const headers = flatHeaders(response.headers);
        pending--;
        nserve.respond(requestId, response.status || 200, headers, body);
    }

    function onRequest(requestId, method, target, headers, body, address) {
        pending++;
        let host = 'localhost';
        for (let i = 0; i < headers.length; i += 2) {
            if (headers[i].length === 4 && headers[i].toLowerCase() === 'host') { host = headers[i + 1]; break; }
        }
        const request = requestFromServer(`http://${host}${target}`, method, headers,
            body === null || method === 'GET' || method === 'HEAD' ? null : body);
        request._ip = address;
        const path = target.split('?')[0];
        for (const r of compiled) {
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
        else send(requestId, new Response('Not Found', { status: 404 }));
    }

    const [id, boundPort] = nserve.listen({
        hostname, port, reusePort: !!options.reusePort, maxRequestBodySize: options.maxRequestBodySize,
        idleTimeout: options.idleTimeout,
    }, onRequest);

    function setRoutes(r) {
        compiled = [];
        if (!r) return;
        for (const path of Object.keys(r)) {
            const value = r[path];
            const c = compileRoute(path);
            c.value = value;
            compiled.push(c);
            // A static Response at a plain path: answered by the server itself.
            if (value instanceof Response && c.rank === 0) {
                const bytes = bodyBytesNow(value);
                if (bytes !== undefined) nserve.staticRoute(id, '*', path, value.status, flatHeaders(value.headers), bytes);
            } else if (value && typeof value === 'object' && !(value instanceof Response) && c.rank === 0) {
                for (const m of Object.keys(value)) {
                    if (value[m] instanceof Response) {
                        const bytes = bodyBytesNow(value[m]);
                        if (bytes !== undefined) nserve.staticRoute(id, m, path, value[m].status, flatHeaders(value[m].headers), bytes);
                    }
                }
            }
        }
        compiled.sort((a, b) => a.rank - b.rank);
    }
    setRoutes(routes);
    return server;
}

module.exports = { serve };
void ReadableStream; void Headers;
