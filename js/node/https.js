// node:https: the server and client need TLS in libhttp (match-bun.md T2-03b); the module loads, its calls throw.
'use strict';
const http = require('node/http');
function unavailable(what) { return () => { throw require('internal/errors').notImplemented(`https.${what}`); }; }
class Agent extends http.Agent { constructor(o) { super(o); this.defaultPort = 443; this.protocol = 'https:'; } }
module.exports = {
    Agent, globalAgent: new Agent({ keepAlive: true }), Server: http.Server,
    createServer: unavailable('createServer'), request: unavailable('request'), get: unavailable('get'),
};
