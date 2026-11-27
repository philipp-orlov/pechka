// node:https: node:http's server and client over libhttp's TLS (the server takes the key and certificate as PEM text).
'use strict';

const http = require('node/http');

class Agent extends http.Agent {
    constructor(options) {
        super(options);
        this.options = options || {};
        this.defaultPort = 443;
        this.protocol = 'https:';
    }
}
const globalAgent = new Agent({ keepAlive: true });

const pem = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? v.map(pem).join('\n') : typeof v === 'string' ? v : Buffer.from(v).toString('utf8'));
class Server extends http.Server {
    constructor(options, listener) {
        if (typeof options === 'function') { listener = options; options = {}; }
        super(options, listener);
        options = options || {};
        // pfx (PKCS#12) is not read yet: key and cert only.
        if (options.pfx) throw require('internal/errors').notImplemented('https.createServer with pfx');
        this._tls = { cert: pem(options.cert), key: pem(options.key), passphrase: options.passphrase === undefined ? '' : String(options.passphrase) };
    }
}

function withHttps(input, options) {
    if (typeof input === 'string' || input instanceof URL) {
        if (typeof options === 'function' || options === undefined) return [input, { _defaultProtocol: 'https:' }, options];
        return [input, Object.assign({}, options, { _defaultProtocol: 'https:' })];
    }
    return [Object.assign({}, input, { _defaultProtocol: 'https:' }), options];
}
function request(input, options, cb) {
    const [a, b, c] = withHttps(input, options);
    return http.request(a, b, c === undefined ? cb : c);
}
function get(input, options, cb) {
    const r = request(input, options, cb);
    r.end();
    return r;
}

module.exports = {
    Agent, globalAgent, Server, request, get,
    createServer: (options, listener) => new Server(options, listener),
};
