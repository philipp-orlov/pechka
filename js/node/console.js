// node:console.
'use strict';
const { console, Console } = require('web/console');
console.Console = Console;
// The console's own state is not part of the module's names.
for (const key of Object.keys(console)) if (key[0] === '_') Object.defineProperty(console, key, { enumerable: false });
/// Bun's console.write: text and bytes to the standard output as they are; the count of bytes written.
console.write ??= function write(...data) {
    let total = 0;
    for (const d of data) {
        if (typeof d !== 'string' && !ArrayBuffer.isView(d) && !(d instanceof ArrayBuffer)) {
            const e = new TypeError('write() expects a string, ArrayBufferView, or ArrayBuffer');
            e.code = 'ERR_INVALID_ARG_TYPE';
            throw e;
        }
        const bytes = typeof d === 'string' ? Buffer.from(d) : d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
        native.write(1, bytes);
        total += bytes.byteLength;
    }
    return total;
};
module.exports = console;
