// _http_incoming: the old name of a part of node:http.
'use strict';
module.exports = { IncomingMessage: require('node/http').IncomingMessage, readStart(socket) {}, readStop(socket) {} };
