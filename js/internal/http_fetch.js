// fetch over http (match-bun.md T4-06) on libhttp's client: the response body is a byte stream fed as it arrives;
// redirects are followed here (up to 20, with the Fetch standard's method rules).
'use strict';

const { Response, Headers } = require('web/fetch_types');
const { ReadableStream, readAll } = require('web/streams');
const nclient = native.client;

const kRedirects = new Set([301, 302, 303, 307, 308]);

/// The request's headers as Bun 1.3.0 sends them: the caller's, names in lower case, then the defaults it left out
/// (connection, user-agent, accept, host, and accept-encoding for fetch), then content-length. Also whether the
/// connection is kept.
function outgoingHeaders(user, host, encoding, bodyLength) {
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
    if (!have.has('user-agent')) out.push('user-agent', 'Bun/1.3.0');
    if (!have.has('accept')) out.push('accept', '*/*');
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
    const names = { 111: 'ConnectionRefused', 110: 'ETIMEDOUT', 104: 'ECONNRESET', 113: 'FailedToOpenSocket', 71: 'BadResponse' };
    let e;
    if (code === 111) e = new Error(`Unable to connect. Is the computer able to access the url?`);
    else if (code === 110) e = new Error('The operation timed out.');
    else e = new Error(message || 'fetch failed');
    e.code = names[code] || 'ConnectionClosed';
    const tls = /^certificate verify failed: (.*)$/.exec(message || '');
    if (tls) {
        // OpenSSL's reason, as Bun names it.
        const reason = tls[1];
        e.code = /self.signed certificate$/.test(reason) ? 'DEPTH_ZERO_SELF_SIGNED_CERT'
            : /self.signed certificate in certificate chain/.test(reason) ? 'SELF_SIGNED_CERT_IN_CHAIN'
            : /unable to get local issuer/.test(reason) ? 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
            : /hostname mismatch|IP address mismatch/.test(reason) ? 'ERR_TLS_CERT_ALTNAME_INVALID'
            : /has expired/.test(reason) ? 'CERT_HAS_EXPIRED'
            : 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
        e.message = reason;
    }
    e.path = url;
    e.errno = code;
    return e;
}

async function bodyBytes(request) {
    const b = request[require('web/fetch_types').kBody];
    if (!b || b.source === null) return null;
    return new Uint8Array(await request.arrayBuffer());
}

async function fetchHttp(request, url, redirects = 0) {
    const tls = url.protocol === 'https:';
    const signal = request.signal;
    const extra = request._extra || {};
    const body = await bodyBytes(request);
    const user = [];
    for (const [k, v] of request.headers) user.push(k, v);
    const decompress = extra.decompress !== false;
    let host = url.hostname;
    if (host.startsWith('[')) host = host.slice(1, -1);
    const port = url.port ? Number(url.port) : tls ? 443 : 80;
    // Bun offers br too; its decoder is not here yet (match-bun.md T2-01).
    const [headers, keepAlive] = outgoingHeaders(user, hostHeader(host, port, tls ? 443 : 80), decompress ? 'gzip, deflate, br, zstd' : 'identity',
        body === null ? null : body.length);
    // `tls: { rejectUnauthorized: false }` (Bun), or NODE_TLS_REJECT_UNAUTHORIZED=0: no certificate check.
    const insecure = tls && ((extra.tls && extra.tls.rejectUnauthorized === false) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0');
    let inflater = null;  // a gzip or deflate body: inflated as it comes
    return new Promise((resolve, reject) => {
        let controller = null;
        let settled = false;
        let response = null;
        const id = nclient.request(
            { method: request.method, host, port, tls, insecure, target: url.pathname + url.search, headers, body, timeout: extra.timeout,
              keepAlive },
            (status, reason, flat) => {
                const h = new Headers();
                for (let i = 0; i < flat.length; i += 2) h.append(flat[i], flat[i + 1]);
                const encoding = decompress && (h.get('content-encoding') || '').trim().toLowerCase();
                if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate' || encoding === 'zstd' || encoding === 'br')
                    inflater = native.zip.stream(false, encoding === 'deflate' ? 3 : encoding === 'zstd' ? 4 : encoding === 'br' ? 5 : 1);
                const stream = request.method === 'HEAD' || status === 204 || status === 304 ? null : new ReadableStream({
                    type: 'bytes',
                    start(c) { controller = c; },
                    cancel() { nclient.cancel(id); },
                });
                response = new Response(stream, { status: status < 200 || status > 599 ? 200 : status, statusText: reason, headers: h });
                response._status = status;
                response._url = url.href;
                response._redirected = redirects > 0;
                if (kRedirects.has(status) && h.has('location') && request.redirect !== 'manual') {
                    // The body of a redirect is not wanted: the next request follows when this one ends.
                    controller = null;
                    return;
                }
                settled = true;
                resolve(response);
            },
            (chunk) => {
                if (!controller) return;
                if (inflater !== null) chunk = inflate(chunk, 0);
                if (chunk !== null && chunk.length) { try { controller.enqueue(chunk); } catch {} }
            },
            () => {
                if (controller && inflater !== null) {
                    const rest = inflate(null, 4);
                    if (rest === null) return;
                    if (rest.length) { try { controller.enqueue(rest); } catch {} }
                }
                if (controller) { try { controller.close(); } catch {} }
                if (!settled && response) {
                    settled = true;
                    follow(response).then(resolve, reject);
                }
            },
            (code, message) => {
                const e = fetchError(code, message, url.href);
                if (signal && signal.aborted) {
                    if (controller) { try { controller.error(signal.reason); } catch {} }
                    if (!settled) { settled = true; reject(signal.reason); }
                    return;
                }
                if (controller) { try { controller.error(e); } catch {} }
                if (!settled) { settled = true; reject(e); }
            });
        /// A piece of a compressed body through the inflater; null after a bad one, which errors the body.
        function inflate(chunk, flush) {
            const out = native.zip.streamWrite(inflater, chunk, flush);
            if (!Array.isArray(out)) return out;
            const e = new Error(`Decompression error: ${out[1]}`);
            e.code = 'ZlibError';
            try { controller.error(e); } catch {}
            controller = null;
            nclient.cancel(id);
            return null;
        }
        if (signal) {
            if (signal.aborted) nclient.cancel(id);
            else signal.addEventListener('abort', () => nclient.cancel(id), { once: true });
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
        const init = { method, headers: request.headers, redirect: request.redirect, signal: request.signal };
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
void readAll;
