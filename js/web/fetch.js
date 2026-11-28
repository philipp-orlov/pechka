// fetch: file: and data: URLs here; http and https go to the HTTP client (match-bun.md T2-03, T4-06).
'use strict';

const { Request, Response, Headers } = require('web/fetch_types');

async function fetch(input, init) {
    const request = new Request(input, init);
    const signal = request._signal;  // null: none was given
    if (signal !== null && signal.aborted) throw signal.reason;
    const url = request._parsedUrl || new URL(request.url);
    switch (url.protocol) {
        case 'data:': return fetchData(url);
        case 'file:': return fetchFile(url);
        case 'http:':
        case 'https:':
            return require('internal/http_fetch').fetchHttp(request, url);
        case 'blob:': {
            const blob = require('web/blob_urls').lookup(url.href);
            if (!blob) throw new TypeError('fetch failed');
            return new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } });
        }
    }
    throw new TypeError(`fetch failed: the scheme ${url.protocol} is not supported`);
}

function fetchData(url) {
    const href = url.href;
    const comma = href.indexOf(',');
    if (comma < 0) throw new TypeError('fetch failed: a data: URL needs a comma');
    let meta = href.slice(5, comma);
    let body = href.slice(comma + 1);
    const base64 = /;base64$/i.test(meta);
    if (base64) meta = meta.slice(0, -7);
    const bytes = base64 ? native.text.decodeBase64(decodeURIComponent(body)) : require('web/url').percentDecode
        ? native.text.encodeUtf8(decodeURIComponent(body)) : native.text.encodeUtf8(body);
    // As Bun: no content-type without a media type; a type without a charset gets charset=utf-8.
    const headers = meta ? { 'content-type': /;\s*charset=/i.test(meta) ? meta : `${meta};charset=utf-8` } : {};
    const r = new Response(bytes, { headers });
    r._url = href;
    return r;
}

async function fetchFile(url) {
    const path = decodeURIComponent(url.pathname);
    const bytes = await new Promise((resolve, reject) => {
        native.fs.readFile(path, false, (err, data) => (err ? reject(require('internal/errors').uvException(err, 'open', path)) : resolve(data)));
    });
    const r = new Response(bytes);  // Bun gives a file: response no content-type
    r._url = url.href;
    return r;
}

fetch.preconnect = () => {};
module.exports = { fetch };
