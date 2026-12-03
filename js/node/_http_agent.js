// _http_agent: the old name of a part of node:http.
'use strict';
const http = require('node/http');
module.exports = { Agent: http.Agent, globalAgent: http.globalAgent };
