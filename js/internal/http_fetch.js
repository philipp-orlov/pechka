// fetch over http (match-bun.md T4-06) on libhttp's client: the response body is a byte stream fed as it arrives;
// redirects are followed here (up to 20, with the Fetch standard's method rules).
'use strict';

const { Headers, responseFromNetwork, IncomingBody } = require('web/fetch_types');
const nclient = native.client;

const kRedirects = new Set([301, 302, 303, 307, 308]);
const kNoExtra = Object.freeze({});
const kAgent = internal.userAgent || 'Bun/1.5.0';

/// The request's headers as Bun 1.4.5 sends them: the caller's, names in lower case, then the defaults it left out
/// (connection, user-agent, accept, host, and accept-encoding for fetch), then content-length. Also whether the
/// connection is kept. node:http (`agent` false) sends no user-agent and no accept of its own.
function outgoingHeaders(user, host, encoding, bodyLength, agent = true) {
    if (user.length === 0 && agent) {
        // None of the caller's (most fetches): the defaults, with no set of names.
        const out = ['connection', 'keep-alive', 'user-agent', kAgent, 'accept', '*/*', 'host', host];
        if (encoding !== null) out.push('accept-encoding', encoding);
        if (bodyLength !== null) out.push('content-length', String(bodyLength));
        return [out, true];
    }
    const out = [];
    const have = new Set();
    let length = null, chunked = false, keep = true;
    for (let i = 0; i < user.length; i += 2) {
        const k = String(user[i]).toLowerCase();
        const v = String(user[i + 1]);
        if (k === 'content-length') { length = v; continue; }
        if (k === 'transfer-encoding') chunked = true;
        if (k === 'connection' && /\bclose\b/i.test(v)) keep = false;
        have.add(k);
        out.push(k, v);
    }
    if (!have.has('connection')) out.push('connection', 'keep-alive');
    if (agent && !have.has('user-agent')) out.push('user-agent', kAgent);
    if (agent && !have.has('accept')) out.push('accept', '*/*');
    if (!have.has('host')) out.push('host', host);
    if (encoding !== null && !have.has('accept-encoding')) out.push('accept-encoding', encoding);
    if (length !== null) out.push('content-length', length);
    else if (bodyLength !== null && !chunked) out.push('content-length', String(bodyLength));
    return [out, keep];
}
function hostHeader(hostname, port, defaultPort) {
    const h = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
    return port && port !== defaultPort ? `${h}:${port}` : h;
}

function fetchError(code, message, url) {
    // Bun's wording and codes.
    const tls = /^certificate verify failed: (.*)$/.exec(message || '');
    let e = /^checkServerIdentity \d+$/.test(message || '') ? require('internal/tls_options').refusalOf(message) : undefined;
    if (e !== undefined) return e;  // what the program's own check gave
    const E = native.fs.errno;  // the system's numbers (Windows numbers the network's errors its own way)
    if (code === E.EHOSTUNREACH && /^Unable to resolve the host/.test(message || '')) {
        let hostname = '';
        try { hostname = new URL(url).hostname; } catch {}
        e = new TypeError(`getaddrinfo ENOTFOUND ${hostname}`);
        e.code = 'ENOTFOUND';
        e.path = url;
        e.syscall = 'getaddrinfo';
        e.hostname = hostname;
        e.errno = 4;
        return e;
    }
    if (code === E.ECONNREFUSED) {
        e = new TypeError('ECONNREFUSED: Unable to connect. Is the computer able to access the url?');
        e.code = 'ECONNREFUSED';
    } else if (code === E.ETIMEDOUT) {
        e = new Error('The operation timed out.');
        e.code = 'ETIMEDOUT';
    } else if (tls) {
        // OpenSSL's reason, as Bun names it.
        e = new TypeError(tls[1].replace('self-signed', 'self signed'));
        e.code = require('internal/tls_options').verifyCodeOf(tls[1]);
        if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID')
            e.message = `${e.code} fetching "${url}". For more information, pass \`verbose: true\` in the second argument to fetch()`;
    } else if (code === E.EPROTO) {
        e = new TypeError('EPROTO: The TLS handshake failed. Does the server speak TLS on this port?');
        e.code = 'EPROTO';
    } else {
        e = new TypeError('ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()');
        e.code = 'ECONNRESET';
    }
    e.path = url;
    e.errno = e instanceof TypeError ? 0 : code;
    return e;
}

/// The value of header `name` (lower case) in the client's flat list [name, value, ...], or null.
function rawHeader(flat, name) {
    for (let i = 0; i < flat.length; i += 2)
        if (flat[i].length === name.length && flat[i].toLowerCase() === name) return flat[i + 1];
    return null;
}

/// The response's promise. A request with no body starts at once and its promise is the exchange's own; one with a body
/// starts when its bytes are read.
function fetchHttp(request, url, redirects = 0) {
    const b = request._bodyState;
    if (!b || b.source === null) return exchange(request, url, redirects, null);
    return request.arrayBuffer().then((bytes) => exchange(request, url, redirects, new Uint8Array(bytes)));
}

function exchange(request, url, redirects, body) {
    try {
        return start(request, url, redirects, body);
    } catch (e) {
        return Promise.reject(e);
    }
}

function start(request, url, redirects, body) {
    const tls = url.protocol === 'https:';
    const signal = request._signal;  // null: none was given
    const extra = request._extra || kNoExtra;
    const user = [];
    if (request.headers._map.size !== 0)
        for (const [k, v] of request.headers) user.push(k, v);
    const decompress = extra.decompress !== false;
    let host = url.hostname;
    if (host.startsWith('[')) host = host.slice(1, -1);
    const port = url.port ? Number(url.port) : tls ? 443 : 80;
    // Bun offers br too; its decoder is not here yet (match-bun.md T2-01).
    let [headers, keepAlive] = outgoingHeaders(user, hostHeader(host, port, tls ? 443 : 80), decompress ? 'gzip, deflate, br, zstd' : 'identity',
        body === null ? null : body.length);
    // A Bun.FetchSession: its pool of connections, and its settings where the request has none.
    let session, scope, tlsOptions = extra.tls;
    if (extra.session !== undefined && extra.session !== null) {
        const sessions = require('bun/fetch_session');
        const s = sessions.stateOf(extra.session);
        scope = s;
        session = sessions.poolOf(s);
        if (!tlsOptions) tlsOptions = s.tls;
        if (!s.keepAlive) {
            // As Bun: no connection header, and the connection closes after the response.
            keepAlive = false;
            const at = headers.indexOf('connection');
            if (at >= 0 && at % 2 === 0 && headers[at + 1] === 'keep-alive') headers.splice(at, 2);
        }
    }
    // `tls: { rejectUnauthorized: false }` (Bun), or NODE_TLS_REJECT_UNAUTHORIZED=0: no certificate check.
    const insecure = tls && ((tlsOptions && tlsOptions.rejectUnauthorized === false) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0');
    // Its own authorities, certificate or server name, or other default authorities: a pool of its own.
    if (tls) session = require('internal/tls_options').poolFor(tlsOptions, scope, insecure) || session;
    let inflater = null;  // a gzip or deflate body: inflated as it comes
    return new Promise((resolve, reject) => {
        let incoming = null;  // the body of the response being received
        let settled = false;
        let response = null;
        const id = nclient.request(
            { method: request.method, host, port, tls, insecure, target: url.pathname + url.search, headers, body, timeout: extra.timeout,
              keepAlive, session },
            (status, reason, flat) => {
                const coding = decompress ? rawHeader(flat, 'content-encoding') : null;
                if (coding !== null) {
                    const encoding = coding.trim().toLowerCase();
                    if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate' || encoding === 'zstd' || encoding === 'br')
                        inflater = native.zip.stream(false, encoding === 'deflate' ? 3 : encoding === 'zstd' ? 4 : encoding === 'br' ? 5 : 1);
                }
                // The body's pieces are kept as they arrive; a stream is made of them only if the program asks for one.
                incoming = request.method === 'HEAD' || status === 204 || status === 304 ? null : new IncomingBody(() => nclient.cancel(id, session));
                response = responseFromNetwork(status, reason, flat, incoming, url.href, redirects > 0);
                if (kRedirects.has(status) && request.redirect !== 'manual' && rawHeader(flat, 'location') !== null) {
                    // The body of a redirect is not wanted: the next request follows when this one ends.
                    incoming = null;
                    return;
                }
                settled = true;
                resolve(response);
            },
            (chunk) => {
                if (incoming === null) return;
                if (inflater !== null) chunk = inflate(chunk, 0);
                if (chunk !== null && chunk.length) incoming.push(chunk);
            },
            () => {
                if (incoming !== null && inflater !== null) {
                    const rest = inflate(null, 4);
                    if (rest === null) return;
                    if (rest.length) incoming.push(rest);
                }
                if (incoming !== null) incoming.end();
                if (!settled && response) {
                    settled = true;
                    follow(response).then(resolve, reject);
                }
            },
            (code, message) => {
                const aborted = signal !== null && signal.aborted;
                const e = aborted ? signal.reason : fetchError(code, message, url.href);
                if (incoming !== null) incoming.fail(e);
                if (!settled) { settled = true; reject(e); }
            });
        /// A piece of a compressed body through the inflater; null after a bad one, which errors the body.
        function inflate(chunk, flush) {
            const out = native.zip.streamWrite(inflater, chunk, flush);
            if (!Array.isArray(out)) return out;
            const e = new Error(`Decompression error: ${out[1]}`);
            e.code = 'ZlibError';
            incoming.fail(e);
            incoming = null;
            nclient.cancel(id, session);
            return null;
        }
        if (signal !== null) {
            if (signal.aborted) nclient.cancel(id, session);
            else signal.addEventListener('abort', () => nclient.cancel(id, session), { once: true });
        }
    });

    async function follow(res) {
        if (request.redirect === 'error') throw new TypeError('fetch failed: redirect mode is set to error');
        if (redirects >= 20) throw new TypeError('fetch failed: too many redirects');
        const location = new URL(res.headers.get('location'), url);
        let method = request.method;
        let keepBody = true;
        if ((res.status === 303 && method !== 'GET' && method !== 'HEAD') || ((res.status === 301 || res.status === 302) && method === 'POST')) {
            method = 'GET';
            keepBody = false;
        }
        const { Request } = require('web/fetch_types');
        const init = { method, headers: request.headers, redirect: request.redirect, signal: request._signal || undefined };
        if (keepBody && body !== null) init.body = body;
        if (!keepBody) {
            const h = new Headers(request.headers);
            for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) h.delete(name);
            init.headers = h;
        }
        if (location.origin !== url.origin) {
            const h = new Headers(init.headers);
            h.delete('authorization');
            h.delete('cookie');
            init.headers = h;
        }
        const next = new Request(location.href, init);
        next._extra = request._extra;
        return fetchHttp(next, location, redirects + 1);
    }
}

module.exports = { fetchHttp, outgoingHeaders, hostHeader };
