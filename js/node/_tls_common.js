// _tls_common: the old name of a part of node:tls.
'use strict';
process.emitWarning('The _tls_common module is deprecated. Use `node:tls` instead.', 'DeprecationWarning', 'DEP0192');
const tls = require('node/tls');
module.exports = { SecureContext: tls.SecureContext, createSecureContext: tls.createSecureContext };
