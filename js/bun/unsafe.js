// Bun.unsafe: the knobs of Bun's engine and allocator. The ones that have no counterpart in this engine check their
// arguments as Bun does and change nothing.
'use strict';

const { makeError } = require('internal/errors');

let aggression = 0;

const unsafe = {
    /// The level that was; a level from 0 to 2 is kept (the engine's collector has no such setting).
    gcAggressionLevel(level) {
        const was = aggression;
        if (level !== undefined && level !== null) {
            const n = level | 0;
            if (n >= 0 && n <= 2) aggression = n;
        }
        return was;
    },
    /// The bytes as a string with no decoding: one character for each byte, or for each element of a Uint16Array.
    arrayBufferToString(buffer) {
        let units;
        if (buffer instanceof Uint16Array) units = buffer;
        else if (ArrayBuffer.isView(buffer) && !(buffer instanceof DataView)) units = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        else if (buffer instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && buffer instanceof SharedArrayBuffer)) units = new Uint8Array(buffer);
        else throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected an ArrayBuffer');
        let out = '';
        for (let i = 0; i < units.length; i += 8192) out += String.fromCharCode.apply(null, units.subarray(i, i + 8192));
        return out;
    },
    /// Bun prints its allocator's statistics on stderr; here, the numbers the process and the engine's heap give.
    mimallocDump() {
        const m = process.memoryUsage();
        const row = (name, bytes) => `${name.padEnd(12)}: ${(bytes / 1048576).toFixed(1).padStart(8)} MiB\n`;
        native.write(2, row('rss', m.rss) + row('heap total', m.heapTotal) + row('heap used', m.heapUsed) + row('external', m.external));
    },
    /// The memory of the process, in bytes.
    memoryFootprint() { return process.memoryUsage().rss; },
    /// Bun scales the thresholds of JavaScriptCore's compilers; this engine has none to scale.
    setJITPolicy(scale) {
        if (typeof scale !== 'number') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'scale must be a number');
        if (!(scale >= 1) || scale === Infinity) {
            throw makeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "scale" is out of range. It must be a finite number >= 1. Received ${scale}`);
        }
    },
};
Object.defineProperty(unsafe.gcAggressionLevel, 'length', { value: 0 });

module.exports = { unsafe };
