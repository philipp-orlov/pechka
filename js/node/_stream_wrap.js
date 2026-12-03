// _stream_wrap: the old name of a part of node:stream.
'use strict';
process.emitWarning('The _stream_wrap module is deprecated.', 'DeprecationWarning', 'DEP0125');
// (Bun answers with node:stream here.)
module.exports = require('node/stream');
