// WebAssembly: the JavaScript API of the WebAssembly standard, from libwasm: its script (embedded as wasm/webassembly.js)
// on its natives (native.wasm).
'use strict';

module.exports = { WebAssembly: require('wasm/webassembly')(native.wasm) };
