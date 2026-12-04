// The package undici, answered from inside as Bun does: the fetch globals, `request` on fetch, and the names of the
// rest (dispatchers that hold nothing, since fetch keeps the connections; functions that throw).
'use strict';
const EventEmitter = require('node/events');
const { Readable } = require('node/stream');

function notImplemented() { throw require('internal/errors').notImplemented('This function of undici'); }

/// A response's body as a Node stream, with the body methods of fetch.
class BodyReadable extends Readable {
    #reader; #used = false;
    constructor(body) {
        super();
        this.#reader = body ? body.getReader() : null;
    }
    _read() {
        this.#used = true;
        if (!this.#reader) return void this.push(null);
        this.#reader.read().then(({ done, value }) => this.push(done ? null : Buffer.from(value.buffer, value.byteOffset, value.byteLength)),
            (e) => this.destroy(e));
    }
    _destroy(err, cb) {
        if (this.#reader) this.#reader.cancel().catch(() => {});
        cb(err);
    }
    get bodyUsed() { return this.#used; }
    async arrayBuffer() {
        const chunks = [];
        for await (const chunk of this) chunks.push(chunk);
        const all = Buffer.concat(chunks);
        return all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength);
    }
    async blob() { return new Blob([await this.arrayBuffer()]); }
    async formData() { notImplemented(); }
    async json() { return JSON.parse(await this.text()); }
    async text() { return Buffer.from(await this.arrayBuffer()).toString(); }
}

async function request(url, options = {}) {
    if (typeof url !== 'string' && !(url instanceof URL)) throw new Error('not implemented');
    const { method = 'GET', headers, body, query, signal, throwOnError = false } = options;
    if (query) {
        url = new URL(url);
        for (const key of Object.keys(query)) url.searchParams.set(key, query[key]);
    }
    const response = await fetch(url, { method, headers, body, signal, redirect: options.maxRedirections === 0 ? 'manual' : 'follow' });
    if (throwOnError && response.status >= 400 && response.status < 600) throw new Error(`Request failed with status code ${response.status}`);
    const responseHeaders = {};
    for (const [name, value] of response.headers) if (name !== 'set-cookie') responseHeaders[name] = value;
    const cookies = response.headers.getSetCookie();
    if (cookies.length) responseHeaders['set-cookie'] = cookies;
    return {
        statusCode: response.status, headers: responseHeaders, body: new BodyReadable(response.body), trailers: undefined,
        opaque: Object.create(null), context: Object.create(null),
    };
}

class Dispatcher extends EventEmitter {}
class Agent extends Dispatcher {}
class BalancedPool extends Dispatcher {}
class RetryAgent extends Dispatcher {}
/// One origin: `request` takes the path and the options.
class Pool extends Dispatcher {
    #origin;
    constructor(origin) { super(); this.#origin = origin; }
    request(options) { return request(new URL(options.path || '/', this.#origin), options); }
}
class Client extends Dispatcher {
    #origin;
    constructor(origin) { super(); this.#origin = origin; }
    request(options) { return request(new URL(options.path || '/', this.#origin), options); }
}
class DispatcherBase extends EventEmitter {}
class ProxyAgent extends DispatcherBase {}
class EnvHttpProxyAgent extends DispatcherBase {}
class DecoratorHandler {}
class RedirectHandler {}
class RetryHandler {}
class MockAgent {}
class MockClient {}
class MockPool {}
class FileReader { constructor() { notImplemented(); } }
class EventSource { constructor() { notImplemented(); } }

class UndiciError extends Error {}
const errors = { UndiciError };
for (const name of ['AbortError', 'BalancedPoolMissingUpstreamError', 'BodyTimeoutError', 'ClientClosedError', 'ClientDestroyedError',
    'ConnectTimeoutError', 'HTTPParserError', 'HeadersOverflowError', 'HeadersTimeoutError', 'InformationalError', 'InvalidArgumentError',
    'InvalidReturnValueError', 'NotSupportedError', 'RequestAbortedError', 'RequestContentLengthMismatchError', 'RequestRetryError',
    'ResponseContentLengthMismatchError', 'ResponseExceededMaxSizeError', 'ResponseStatusCodeError', 'SecureProxyConnectionError', 'SocketError'])
    errors[name] = { [name]: class extends UndiciError {} }[name];

let globalDispatcher = new Dispatcher();

const web = require('web/websocket');
module.exports = {
    fetch: (input, init) => fetch(input, init), Headers, Request, Response, FormData, File, FileReader, EventSource,
    WebSocket: web.WebSocket, CloseEvent: web.CloseEvent, MessageEvent: web.MessageEvent, ErrorEvent: web.ErrorEvent,
    request, stream: notImplemented, pipeline: notImplemented, connect: notImplemented, upgrade: notImplemented,
    Dispatcher, Agent, BalancedPool, Client, Pool, ProxyAgent, EnvHttpProxyAgent, RetryAgent,
    DecoratorHandler, RedirectHandler, RetryHandler, MockAgent, MockClient, MockPool,
    errors, mockErrors: {}, caches: {},
    interceptors: { redirect: notImplemented, retry: notImplemented, dump: notImplemented },
    util: { parseHeaders: notImplemented, headerNameToString: notImplemented },
    buildConnector: () => notImplemented, createRedirectInterceptor: () => new RedirectHandler(),
    getGlobalDispatcher: () => globalDispatcher, setGlobalDispatcher(dispatcher) { globalDispatcher = dispatcher; },
    getGlobalOrigin() {}, setGlobalOrigin() {},
    getCookies: notImplemented, setCookie: notImplemented, deleteCookie: notImplemented, getSetCookies: notImplemented,
    parseMIMEType: notImplemented, serializeAMimeType: notImplemented, ping: notImplemented,
};
