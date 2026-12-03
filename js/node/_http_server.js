// _http_server: the old name of a part of node:http.
'use strict';
const http = require('node/http');
module.exports = { Server: http.Server, ServerResponse: http.ServerResponse };
