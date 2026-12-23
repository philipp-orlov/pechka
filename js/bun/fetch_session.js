// Bun.FetchSession: connection settings and a keep-alive pool of its own. `session.fetch` is fetch with that
// session; `fetch(url, { session })` does the same. No connection is shared between two sessions, or with plain fetch.
'use strict';

const { makeError } = require('internal/errors');

const kState = new WeakMap();  // FetchSession -> its state

function invalid(message) { return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message); }

/// How node's argument errors name a value that was received.
function received(v) {
    if (v === null || v === undefined) return `Received ${v}`;
    if (typeof v === 'function') return `Received function ${v.name}`;
    if (typeof v === 'object') return v.constructor && v.constructor.name ? `Received an instance of ${v.constructor.name}` : 'Received an object';
    return `Received type ${typeof v} (${require('node/util').inspect(v)})`;
}

function checkProxy(proxy) {
    if (proxy === undefined || proxy === null || proxy === '' || proxy === false) return;
    let url = proxy;
    if (typeof proxy === 'object' && !(proxy instanceof URL)) {
        if (proxy.url === undefined) throw invalid(`The "proxy" argument must be a string, a URL, an object with a "url", or false. ${received(proxy)}`);
        url = proxy.url;
    } else if (typeof proxy !== 'string' && !(proxy instanceof URL)) {
        throw invalid(`The "proxy" argument must be a string, a URL, an object with a "url", or false. ${received(proxy)}`);
    }
    if (!(url instanceof URL) && (typeof url !== 'string' || !URL.canParse(url))) throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'fetch() proxy URL is invalid');
}

function checkTls(tls) {
    if (typeof tls !== 'object') throw invalid("FetchSession: 'tls' must be an object");
    if (tls.checkServerIdentity !== undefined && typeof tls.checkServerIdentity !== 'function') {
        throw invalid(`The "tls.checkServerIdentity" property must be of type function. Received ${typeof tls.checkServerIdentity}`);
    }
    const ca = tls.ca;
    const one = (v) => typeof v === 'string' || v instanceof ArrayBuffer || ArrayBuffer.isView(v) || v instanceof Blob;
    if (ca !== undefined && ca !== null && !one(ca) && !(Array.isArray(ca) && ca.every(one))) {
        throw invalid('TLSOptions.ca must be of type string, ArrayBuffer, Blob, array of <string, ArrayBuffer, or Blob>, or null');
    }
    if (tls.rejectUnauthorized !== undefined && typeof tls.rejectUnauthorized !== 'boolean') throw invalid('TLSOptions.rejectUnauthorized must be a boolean');
}

function FetchSession() {
    if (new.target === undefined) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', "FetchSession constructor cannot be invoked without 'new'");
    const options = arguments[0];
    // id: the native pool, made at the first request; pools: those of its requests with TLS settings. idle: seconds a kept connection waits (0: the client's own).
    const s = { id: 0, pools: [], keepAlive: true, idle: 0, tls: undefined, fetch: undefined };
    if (options !== undefined && options !== null) {
        if (typeof options !== 'object' && typeof options !== 'function') throw invalid('FetchSession: options must be an object');
        checkProxy(options.proxy);
        if (options.tls !== undefined && options.tls !== null) {
            checkTls(options.tls);
            s.tls = options.tls;
        }
        const keep = options.keepAlive;
        if (keep !== undefined && keep !== null) {
            if (typeof keep === 'boolean') s.keepAlive = keep;
            else if (typeof keep !== 'object') throw invalid("FetchSession: 'keepAlive' must be a boolean or an object");
            else {
                const idle = keep.idleTimeout;
                if (idle !== undefined) {
                    if (typeof idle !== 'number' || !(idle > 0)) throw invalid("FetchSession: 'keepAlive.idleTimeout' must be a positive number");
                    // (Bun's longest is 238 minutes.)
                    s.idle = Math.min(idle, 238 * 60);
                }
                const max = keep.maxIdleSockets;
                if (max !== undefined) {
                    if (typeof max !== 'number') throw invalid(`The "keepAlive.maxIdleSockets" property must be of type number. Received ${typeof max}`);
                    if (!Number.isInteger(max)) throw invalid('The "keepAlive.maxIdleSockets" property must be of type integer. Received number');
                    if (max < 1 || max > 65535) {
                        throw makeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "keepAlive.maxIdleSockets" is out of range. It must be >= 1 and <= 65535. Received ${max}`);
                    }
                }
            }
        }
        if (options.unix !== undefined && options.unix !== null && (typeof options.unix !== 'string' || options.unix === '')) {
            throw invalid("FetchSession: 'unix' must be a non-empty string");
        }
    }
    kState.set(this, s);
}

/// The state of a session given to fetch; fetch's error for another value.
function stateOf(session) {
    const s = kState.get(session);
    if (s === undefined) throw invalid("fetch: 'session' must be a Bun.FetchSession");
    return s;
}
/// The native pool of a session's state, made at the first request.
function poolOf(s) {
    if (s.id === 0) s.id = native.client.session(s.idle * 1000);
    return s.id;
}

function received2(v) {
    return v !== null && typeof v === 'object' && v.constructor && v.constructor.name ? `an instance of ${v.constructor.name}` : String(v);
}
const proto = {
    /// Closes the idle connections. The session stays usable: the next request opens a new one.
    close() {
        const s = kState.get(this);
        if (s === undefined) throw makeError(TypeError, 'ERR_INVALID_THIS', `Expected this to be instanceof FetchSession, but received ${received2(this)}`);
        for (const id of [s.id, ...s.pools]) if (id !== 0) native.client.sessionClose(id);
    },
    get fetch() {
        const s = kState.get(this);
        if (s === undefined) throw new TypeError('The FetchSession.fetch getter can only be used on instances of FetchSession');
        if (s.fetch === undefined) {
            const session = this;
            const { fetchWith } = require('web/fetch');
            s.fetch = (...args) => fetchWith(session, args.length, args[0], args[1]);
            Object.defineProperty(s.fetch, 'name', { value: 'bound fetch', configurable: true });
            Object.defineProperty(s.fetch, 'length', { value: 1, configurable: true });
        }
        return s.fetch;
    },
};
for (const name of ['close', 'fetch']) Object.defineProperty(proto, name, { configurable: false });
Object.defineProperty(proto, 'constructor', { value: FetchSession, writable: true, enumerable: false, configurable: true });
Object.defineProperty(proto, Symbol.dispose, {
    value: function dispose(_) { proto.close.call(this); }, writable: false, enumerable: false, configurable: true,
});
Object.defineProperty(proto, Symbol.toStringTag, { value: 'FetchSession', configurable: true });
FetchSession.prototype = proto;

// Bun shows the members of the prototype.
if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
// (The bound fetch is shown under the name of the getter, as in Bun.)
const shownFetch = { fetch() {} }.fetch;
internal.inspectForms.set(proto, () => ({ close: proto.close, fetch: shownFetch, '[Symbol(Symbol.dispose)]': proto[Symbol.dispose] }));

module.exports = { FetchSession, stateOf, poolOf };
