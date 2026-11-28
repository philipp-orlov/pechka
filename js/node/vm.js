// node:vm (match-bun.md T5-14), without realms of its own: runInThisContext evaluates in the global scope; a context
// is its object, and code run in it reads and writes the object's properties first, the global object's built-ins after
// (a `with` over a proxy of the object, with a direct eval inside). What differs from node: a context has the same
// built-ins as the program (no fresh Array or Object), and top-level `var` and function declarations of the code stay
// in that run instead of becoming properties of the context.
'use strict';

const kContext = Symbol('vm.context');

function invalidArg(name, expected, value) {
    const e = new TypeError(`The "${name}" argument must be ${expected}. Received ${value === null ? 'null' : typeof value}`);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

function createContext(object = {}, options) {
    if (object === null || typeof object !== 'object') throw invalidArg('contextObject', 'of type object', object);
    if (isContext(object)) return object;
    // The proxy the code sees: every name is the object's (a missing one falls back to the global object's).
    const proxy = new Proxy(object, {
        has(target, key) { return typeof key === 'string' && key !== '__vmCode__' && key !== 'eval'; },
        get(target, key) {
            if (key === Symbol.unscopables) return undefined;
            if (key in target) return target[key];
            return globalThis[key];  // a name neither has reads as undefined (so `typeof x` works)
        },
        set(target, key, value) { target[key] = value; return true; },
    });
    Object.defineProperty(object, kContext, { value: proxy, enumerable: false });
    return object;
}

function isContext(object) {
    if (object === null || typeof object !== 'object') throw invalidArg('object', 'of type object', object);
    return Object.prototype.hasOwnProperty.call(object, kContext);
}

// A sloppy function, so that `with` and a direct eval work: its own names are ones no program uses.
const runIn = new Function('__vmSandbox__', '__vmCode__', 'with (__vmSandbox__) { return eval(__vmCode__); }');

function runCode(code, context) {
    if (!isContext(context)) {
        const e = new TypeError('The "contextifiedObject" argument must be an vm.Context');
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    return runIn.call(context, context[kContext], String(code));
}

class Script {
    constructor(code, options) {
        this._code = String(code === undefined ? '' : code);
        this._filename = (typeof options === 'string' ? options : options && options.filename) || 'evalmachine.<anonymous>';
    }
    runInThisContext() { return native.evalScript(this._code, this._filename); }
    runInContext(context) { return runCode(this._code, context); }
    runInNewContext(sandbox) { return runCode(this._code, createContext(sandbox === undefined ? {} : sandbox)); }
    createCachedData() { return Buffer.alloc(0); }
}

function runInThisContext(code, options) { return new Script(code, options).runInThisContext(); }
function runInContext(code, context, options) { return runCode(code, context); }
function runInNewContext(code, sandbox, options) { return runCode(code, createContext(sandbox === undefined ? {} : sandbox)); }

function compileFunction(code, params = [], options = {}) {
    const fn = new Function(...params, String(code));
    if (options.contextExtensions && options.contextExtensions.length) {
        const ext = Object.assign({}, ...options.contextExtensions);
        createContext(ext);
        return function (...args) { return runIn.call(this, ext[kContext], `(${fn.toString()})`).apply(this, args); };
    }
    return fn;
}

const constants = { USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol('vm_dynamic_import_main_context_default'), DONT_CONTEXTIFY: Symbol('vm_context_no_contextify') };

module.exports = {
    Script, createContext, isContext, runInThisContext, runInContext, runInNewContext, compileFunction, constants,
    measureMemory: () => Promise.reject(Object.assign(new Error('vm.measureMemory is not supported'), { code: 'ERR_NOT_SUPPORTED' })),
};
