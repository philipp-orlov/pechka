// _http_outgoing: the old name of a part of node:http.
'use strict';
const http = require('node/http');
module.exports = { OutgoingMessage: http.OutgoingMessage, validateHeaderName: http.validateHeaderName, validateHeaderValue: http.validateHeaderValue };
