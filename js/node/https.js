// node:https: node:http's server and client over TLS (the server is a tls.Server).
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

const Server = require('internal/http_server').serverOn(require('node/tls').Server);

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

for (const C of [Server, Agent]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

module.exports = {
    Agent, globalAgent, Server, request, get,
    createServer: (options, listener) => new Server(options, listener),
};
