// fetch over http (match-bun.md T4-06) on libhttp's client: the response body is a byte stream fed as it arrives;
// redirects are followed here (up to 20, with the Fetch standard's method rules).
'use strict';

const { Response, Headers } = require('web/fetch_types');
const { ReadableStream, readAll } = require('web/streams');
const nclient = native.client;

const kRedirects = new Set([301, 302, 303, 307, 308]);

function fetchError(code, message, url) {
    // Bun's wording and codes.
    const names = { 111: 'ConnectionRefused', 110: 'ETIMEDOUT', 104: 'ECONNRESET', 113: 'FailedToOpenSocket', 71: 'BadResponse' };
    let e;
    if (code === 111) e = new Error(`Unable to connect. Is the computer able to access the url?`);
    else if (code === 110) e = new Error('The operation timed out.');
    else e = new Error(message || 'fetch failed');
    e.code = names[code] || 'ConnectionClosed';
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
    if (url.protocol === 'https:') throw require('internal/errors').notImplemented('fetch over https (the TLS client is a later card)');
    const signal = request.signal;
    const extra = request._extra || {};
    const body = await bodyBytes(request);
    const headers = [];
    let hasUA = false, hasAccept = false, hasEncoding = false;
    for (const [k, v] of request.headers) {
        headers.push(k, v);
        if (k === 'user-agent') hasUA = true;
        else if (k === 'accept') hasAccept = true;
        else if (k === 'accept-encoding') hasEncoding = true;
    }
    if (!hasUA) headers.push('User-Agent', `Bun/1.3.0`);
    if (!hasAccept) headers.push('Accept', '*/*');
    if (!hasEncoding) headers.push('Accept-Encoding', 'identity');
    let host = url.hostname;
    if (host.startsWith('[')) host = host.slice(1, -1);
    const port = url.port ? Number(url.port) : 80;
    return new Promise((resolve, reject) => {
        let controller = null;
        let settled = false;
        let response = null;
        const id = nclient.request(
            { method: request.method, host, port, target: url.pathname + url.search, headers, body, timeout: extra.timeout,
              keepAlive: request.keepalive !== false },
            (status, reason, flat) => {
                const h = new Headers();
                for (let i = 0; i < flat.length; i += 2) h.append(flat[i], flat[i + 1]);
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
            (chunk) => { if (controller) { try { controller.enqueue(chunk); } catch {} } },
            () => {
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

module.exports = { fetchHttp };
void readAll;
