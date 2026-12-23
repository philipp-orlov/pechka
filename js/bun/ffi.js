// bun:ffi and Bun.FFI: C functions of a shared library called from JavaScript, pointers, and JavaScript functions as C
// callbacks; on native.ffi (natives_ffi.cpp), which converts the arguments and makes the call.
'use strict';

const n = native.ffi();

// Bun's numbers, each also under its own number, then the names in Bun's order.
const FFIType = {};
for (let i = 0; i < 18; i++) FFIType[i] = i;
Object.assign(FFIType, {
    bool: 11, c_int: 5, c_uint: 6, char: 0, 'char*': 12, double: 9, f32: 10, f64: 9, float: 10, i16: 3, i32: 5, i64: 7, i8: 1,
    int: 5, int16_t: 3, int32_t: 5, int64_t: 7, int8_t: 1, isize: 7, u16: 4, u32: 6, u64: 8, u8: 2, uint16_t: 4, uint32_t: 6,
    uint64_t: 8, uint8_t: 2, usize: 8, 'void*': 12, ptr: 12, pointer: 12, void: 13, cstring: 14, i64_fast: 15, u64_fast: 16,
    function: 17, callback: 17, fn: 17, napi_env: 18, napi_value: 19, buffer: 20, buffer_length: 21, buffer_bytelength: 21,
});
const kVoid = 13, kNapiEnv = 18, kNapiValue = 19, kBuffer = 20, kBufferLength = 21;

function fail(Class, code, message) {
    const e = new Class(message);
    if (code) e.code = code;
    return e;
}

function kindOf(type, what) {
    if (typeof type === 'string') {
        if (!Object.prototype.hasOwnProperty.call(FFIType, type)) throw fail(TypeError, 'ERR_INVALID_ARG_VALUE', `Unknown ${what}${type}`);
        return FFIType[type];
    }
    if (!Number.isInteger(type) || type < 0 || type > kBufferLength) throw new Error('invalid ABI type');
    return type;
}

/// The kinds of { args, returns }, checked as Bun checks them.
function signature(options, callback) {
    const args = [];
    if (options.args !== undefined) {
        if (!Array.isArray(options.args)) throw new Error('Expected an object with "args" as an array');
        for (const type of options.args) args.push(kindOf(type, 'type '));
    }
    const returns = options.returns === undefined ? kVoid : kindOf(options.returns, 'return type ');
    for (const kind of [returns, ...args]) {
        if (kind === kNapiEnv || kind === kNapiValue) {
            throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'napi_env / napi_value are only supported in bun:ffi cc() (compiled C source), not in dlopen/linkSymbols/CFunction/JSCallback');
        }
    }
    if (returns === kBuffer) throw new Error('Cannot return a buffer to JavaScript (since byteLength and byteOffset are unknown)');
    if (returns === kBufferLength) throw new Error('buffer_length is an argument-only type; it cannot be a return type');
    if (args.includes(kVoid)) throw new TypeError(callback ? 'bun:ffi: unsupported callback signature' : 'bun:ffi: unsupported signature');
    return { args, returns };
}

function symbolEntries(symbols) {
    if (symbols === null || typeof symbols !== 'object') throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected an options object with symbol names');
    const entries = Object.entries(symbols);
    if (entries.length === 0) throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected at least one symbol');
    for (const [name, options] of entries) {
        if (options === null || typeof options !== 'object') throw fail(TypeError, 'ERR_INVALID_ARG_VALUE', `Expected an object for key "${name}"`);
    }
    return entries;
}

/// The function that calls the C function at `address`, with its address as `ptr` (and itself as `native`, as in Bun).
function bind(name, address, sig) {
    const f = n.bind(name, address, sig.args, sig.returns);
    Object.defineProperty(f, 'ptr', { value: Number(address) });
    Object.defineProperty(f, 'native', { value: f });
    return f;
}

function addressOf(name, options) {
    const p = options.ptr;
    if (!((typeof p === 'number' || typeof p === 'bigint') && p != 0)) {
        throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', `Symbol "${name}" is missing a "ptr" field. When using linkSymbols() or CFunction(), you must provide a "ptr" field with the memory address of the native function.`);
    }
    return p;
}

// What dlopen and linkSymbols give: { symbols, close() } on a prototype of their own.
const kState = Symbol('ffi');
const libraryPrototype = {};
Object.defineProperties(libraryPrototype, {
    close: {
        value: function close() {
            const state = this[kState];
            if (state.handle !== undefined) n.close(state.handle);
            state.handle = undefined;
        },
        writable: true, enumerable: true,
    },
    symbols: { get() { return this[kState].symbols; }, enumerable: true },
    [Symbol.toStringTag]: { value: 'FFI', configurable: true },
});
function library(symbols, handle) {
    const lib = Object.create(libraryPrototype);
    Object.defineProperty(lib, kState, { value: { symbols, handle } });
    return lib;
}

function libraryPath(path) {
    if (typeof path === 'string') return path;
    if (path instanceof URL) return require('node/url').fileURLToPath(path);
    if (path && typeof path.name === 'string') return path.name;  // a Bun.file
    return path;
}

/// Bun.FFI.dlopen: an error is returned, not thrown.
function nativeDlopen(path, symbols) {
    if (path === undefined && symbols === undefined) return fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected string');
    try {
        const entries = symbolEntries(symbols);
        const name = String(path);
        let handle = n.open(name);
        // A name the system does not find is tried in the working directory, and that failure is the one reported.
        if (typeof handle === 'string' && !require('node/path').isAbsolute(name)) handle = n.open(require('node/path').resolve(name));
        if (typeof handle === 'string') {
            return Object.assign(fail(Error, undefined, `Failed to open library "${name}": ${handle}`), { syscall: 'dlopen', errno: 0, code: 'ERR_DLOPEN_FAILED' });
        }
        const out = {};
        for (const [symbol, options] of entries) {
            const sig = signature(options);
            const address = n.sym(handle, symbol);
            if (address === 0) {
                n.close(handle);
                return fail(TypeError, 'ERR_INVALID_ARG_TYPE', `Symbol "${symbol}" not found in "${name}"`);
            }
            out[symbol] = bind(symbol, address, sig);
        }
        return library(out, handle);
    } catch (e) {
        return e;
    }
}

function dlopen(path, options) {
    const result = nativeDlopen(libraryPath(path), options);
    if (result instanceof Error) throw result;
    result.close = result.close.bind(result);
    return result;
}

function linkSymbols(options) {
    const out = {};
    for (const [name, symbol] of symbolEntries(options)) {
        const sig = signature(symbol);
        out[name] = bind(name, addressOf(name, symbol), sig);
    }
    return library(out, undefined);
}

let cfunctions = 0;
function CFunction(options) {
    if (options === null || typeof options !== 'object') throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected an options object with a "ptr"');
    const sig = signature(options);
    const f = bind('CFunction' + cfunctions++, addressOf('CFunction', options), sig);
    f.close = function closeJSCFFICFunction() {};
    return f;
}

class JSCallback {
    constructor(callback, options) {
        if (options === null || typeof options !== 'object') throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected object');
        if (typeof callback !== 'function') throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'Expected callback function');
        const sig = signature(options, true);
        const threadsafe = !!options.threadsafe;
        // (`ptr` can be defined again: close() makes it null.)
        Object.defineProperty(this, 'ptr', { value: n.callback(callback, sig.args, sig.returns, threadsafe), configurable: true });
        Object.defineProperty(this, 'threadsafe', { value: threadsafe });
    }
    close() {
        if (this.ptr === null) return;
        n.closeCallback(this.ptr);
        Object.defineProperty(this, 'ptr', { value: null, configurable: true });
    }
    [Symbol.toPrimitive]() { return this.ptr; }
    [Symbol.dispose]() { this.close(); }
}

/// A string from the bytes at a pointer. Bun gives a primitive string for `new CString(ptr)` too; a constructor written
/// in JavaScript cannot, so `new` gives a String object here.
function CString(ptr, byteOffset, byteLength) {
    const text = ptr === undefined || ptr === null || ptr == 0 ? '' : n.cstring(ptr, byteOffset, byteLength);
    return new.target ? new String(text) : text;
}

const nativePtr = n.ptr;
const ptr = (view, byteOffset) => (byteOffset === undefined ? nativePtr(view) : nativePtr(view, byteOffset));

const toArrayBuffer = n.toArrayBuffer;
function toBuffer(ptr) {
    const buffer = toArrayBuffer.apply(undefined, arguments);
    return Buffer.from(buffer, 0, buffer.byteLength);
}

const kCTypes = ['char', 'int8_t', 'uint8_t', 'int16_t', 'uint16_t', 'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'double', 'float',
    'bool', 'void*', 'void', 'void*', 'int64_t', 'uint64_t', 'void*', 'napi_env', 'napi_value', 'void*', 'size_t'];
/// Bun gives the C source of the wrapper it compiles for each symbol. Here no wrapper is compiled: the text is the C
/// declaration of the function that is called.
function nativeViewSource(symbols, isCallback) {
    const one = (name, options) => {
        const sig = signature(options, isCallback);
        const args = sig.args.map((kind, i) => kCTypes[kind] + ' arg' + i).join(', ');
        return `/* --- The Function To Call */\n${kCTypes[sig.returns]} ${name}(${args});\n`;
    };
    if (isCallback) return '// bun:ffi callbacks call JavaScript from a fixed set of C functions (no C source is generated)\n' + one('callback', symbols);
    return symbolEntries(symbols).map(([name, options]) => one(name, options));
}
function viewSource(symbols, isCallback) { return nativeViewSource(symbols, isCallback); }

function cc(options) {
    if (internal.noFfiCc) throw fail(Error, 'ERR_FFI_CC_DISABLED', 'Cannot compile C code because the bun:ffi C compiler is disabled.');
    if (options === null || typeof options !== 'object') throw new Error('Expected options to be an object');
    const symbols = options.symbols;
    if (symbols === null || typeof symbols !== 'object') {
        throw fail(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "symbols" argument must be of type object. Received ' + (symbols === undefined || symbols === null ? String(symbols) : 'type ' + typeof symbols));
    }
    if (Object.keys(symbols).length === 0) throw new Error('Expected at least one exported symbol');
    throw fail(Error, 'ERR_NOT_SUPPORTED', 'bun:ffi cc() compiles C with the TinyCC compiler inside Bun; pechka has no C compiler inside. Compile the source to a shared library and load it with dlopen()');
}

const suffix = process.platform === 'darwin' ? 'dylib' : process.platform === 'win32' ? 'dll' : 'so';

const FFI = {
    viewSource: Object.defineProperty(nativeViewSource, 'name', { value: 'viewSource' }),
    dlopen: Object.defineProperty(nativeDlopen, 'name', { value: 'dlopen' }),
    linkSymbols, toBuffer, toArrayBuffer, CString, ptr: nativePtr, read: n.read,
};
for (const name of ['viewSource', 'dlopen']) Object.defineProperty(FFI[name], 'length', { value: 1 });

module.exports = {
    CFunction, CString, FFIType, JSCallback, dlopen,
    linkSymbols: function linkSymbols(options) { return FFI.linkSymbols(options); },
    native: { dlopen: nativeDlopen, callback() { throw new Error('Deprecated. Use new JSCallback(options, fn) instead'); } },
    ptr, read: n.read, suffix, toArrayBuffer, toBuffer, viewSource, cc,
};
// Bun.FFI, under a symbol: not one of the module's named exports.
module.exports[Symbol.for('Bun.FFI')] = FFI;
