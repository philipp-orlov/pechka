// process.stdin: fd 0 as a stream the loop reads (a pipe, a terminal, or a file).
'use strict';

const { FdReadable } = require('internal/pipe_stream');

function makeStdin() {
    const s = new FdReadable(0);
    s.isTTY = native.isatty(0);
    s.isRaw = false;
    s.setRawMode = function setRawMode(mode) { this.isRaw = !!mode; return this; };
    return s;
}

module.exports = { makeStdin };
