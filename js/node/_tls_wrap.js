// _tls_wrap: the old name of a part of node:tls.
'use strict';
process.emitWarning('The _tls_wrap module is deprecated. Use `node:tls` instead.', 'DeprecationWarning', 'DEP0192');
const tls = require('node/tls');
module.exports = { TLSSocket: tls.TLSSocket, Server: tls.Server, createServer: tls.createServer, connect: tls.connect };
