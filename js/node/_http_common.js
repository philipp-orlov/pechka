// _http_common: the old name of a part of node:http.
'use strict';
const http = require('node/http');
// (The parser is native in pechka: HTTPParser, parsers and freeParser are not here.)
const kTokenChar = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
module.exports = {
    CRLF: '\r\n',
    MAX_HEADER_PAIRS: 2000,
    _checkInvalidHeaderChar: (value) => /[^\t\x20-\x7e\x80-\xff]/.test(value),
    _checkIsHttpToken: (name) => kTokenChar.test(name),
    chunkExpression: /(?:^|\W)chunked(?:$|\W)/i,
    continueExpression: /(?:^|\W)100-continue(?:$|\W)/i,
    methods: http.METHODS,
    validateHeaderName: http.validateHeaderName,
    validateHeaderValue: http.validateHeaderValue,
};
