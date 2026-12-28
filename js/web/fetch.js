// fetch: file: and data: URLs here; http and https go to the HTTP client (match-bun.md T2-03, T4-06).
'use strict';

const { Request, Response, Headers } = require('web/fetch_types');

let fetchHttp = null;  // internal/http_fetch's, loaded at the first http fetch

/// Not an async function: the promise of an http fetch is returned as it is, with no other promise to adopt it (two
/// turns of the job queue less for each fetch). What throws before the request starts is a rejection, as before.
function fetch(input, init) {
    try {
        return start(input, init);
    } catch (e) {
        return Promise.reject(e);
    }
}

/// fetch of a Bun.FetchSession: the session takes the place of the one `init` names.
function fetchWith(session, count, input, init) {
    try {
        if (count === 0) throw Object.assign(new TypeError('fetch() expects a string but received no arguments.'), { code: 'ERR_MISSING_ARGS' });
        return start(input, init, session);
    } catch (e) {
        return Promise.reject(e);
    }
}

function start(input, init, session) {
    if (init === undefined && session === undefined && typeof input === 'string' && input.startsWith('data:')) return Promise.resolve(fetchData(new URL(input)));
    let request;
    try {
        request = new Request(input, init);
    } catch (e) {
        if (e.code === 'ERR_INVALID_URL') e.message = 'fetch() URL is invalid';
        throw e;
    }
    if (session !== undefined) request._extra = { ...request._extra, session };
    const signal = request._signal;  // null: none was given
    if (signal !== null && signal.aborted) throw signal.reason;
    const url = request._parsedUrl || new URL(request.url);
    switch (url.protocol) {
        case 'data:': return Promise.resolve(fetchData(url));
        case 'file:': return fetchFile(url);
        case 'http:':
        case 'https:':
            if (fetchHttp === null) fetchHttp = require('internal/http_fetch').fetchHttp;
            return fetchHttp(request, url);
        case 'blob:': {
            const blob = require('web/blob_urls').lookup(url.href);
            if (!blob) throw new TypeError('fetch failed');
            return Promise.resolve(new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } }));
        }
    }
    throw Object.assign(new TypeError('protocol must be http:, https: or s3:'), { code: 'ERR_INVALID_ARG_VALUE' });
}

function fetchData(url) {
    const href = url.href;
    const comma = href.indexOf(',');
    if (comma < 0) throw new TypeError('fetch failed: a data: URL needs a comma');
    let meta = href.slice(5, comma);
    let body = href.slice(comma + 1);
    const base64 = /;base64$/i.test(meta);
    if (base64) meta = meta.slice(0, -7);
    const bytes = base64 ? native.text.decodeBase64(decodeURIComponent(body)) : native.text.encodeUtf8(decodeURIComponent(body));
    // As Bun: no content-type without a media type; a type without a charset gets charset=utf-8.
    const headers = meta ? { 'content-type': /;\s*charset=/i.test(meta) ? meta : `${meta};charset=utf-8` } : {};
    const r = new Response(bytes, { headers });
    r._url = href;
    return r;
}

async function fetchFile(url) {
    const path = process.platform === 'win32' ? require('node/url').fileURLToPath(url) : decodeURIComponent(url.pathname);
    const bytes = await new Promise((resolve, reject) => {
        native.fs.readFile(path, false, (err, data) => (err ? reject(require('internal/errors').uvException(err, 'open', path)) : resolve(data)));
    });
    const r = new Response(bytes);  // Bun gives a file: response no content-type
    r._url = url.href;
    return r;
}

fetch.preconnect = () => {};
module.exports = { fetch, fetchWith };
