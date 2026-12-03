// node:wasi. The engine has no WebAssembly, so a WASI object can be made and nothing can start on it.
'use strict';

function noWebAssembly() { return new Error('WebAssembly is not available in pechka: node:wasi cannot run a module'); }

class WASI {
    constructor(options = {}) {
        this.env = options.env || {};
        this.wasiImport = {};
    }
    getImports(module) { throw noWebAssembly(); }
    start(instance) { throw noWebAssembly(); }
}

module.exports = { WASI };
