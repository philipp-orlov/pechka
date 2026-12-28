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
const { refuse, allowed } = require('internal/code_strings');
const runSource = allowed(() => new Function('__vmSandbox__', '__vmCode__', 'with (__vmSandbox__) { return eval(__vmCode__); }'));
function runIn(sandbox, code) { return allowed(() => runSource.call(this, sandbox, code)); }

function runCode(code, context) {
    refuse();
    if (!isContext(context)) {
        const e = new TypeError('The "contextifiedObject" argument must be an vm.Context');
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    return runIn.call(context, context[kContext], String(code));
}

class Script {
    #code; #run;
    constructor(code, options) {
        refuse();
        this.#code = code === undefined ? '' : `${code}`;
        this.#run = native.compileScript(this.#code, (typeof options === 'string' ? options : options && options.filename) || 'evalmachine.<anonymous>');
    }
    runInThisContext() { return this.#run(); }
    runInContext(context) { return runCode(this.#code, context); }
    runInNewContext(sandbox) { return runCode(this.#code, createContext(sandbox === undefined ? {} : sandbox)); }
    createCachedData() { return Buffer.alloc(0); }
    get sourceMapURL() {}
    get cachedData() {}
    get cachedDataProduced() {}
    get cachedDataRejected() {}
}
function createScript(code, options) { return new Script(code, options); }

let moduleCount = 0;
const kNamespace = Symbol('namespace'), kValues = Symbol('values'), kEvaluate = Symbol('evaluate');
class Module {
    #status = 'unlinked'; #error; #identifier; #context;
    constructor(options) {
        if (new.target === Module) throw new TypeError('Module is not a constructor');
        this.#identifier = (options && options.identifier) || `vm:module(${moduleCount++})`;
        this.#context = options && options.context;
    }
    get identifier() { return this.#identifier; }
    get context() { return this.#context; }
    get status() { return this.#status; }
    get namespace() {
        if (this.#status === 'unlinked') throw moduleError('ERR_VM_MODULE_STATUS', 'Module status must not be unlinked or linking');
        return this[kNamespace];
    }
    get error() {
        if (this.#status !== 'errored') throw moduleError('ERR_VM_MODULE_STATUS', 'Module status must be errored');
        return this.#error;
    }
    async link(linker) { if (this.#status === 'unlinked') this.#status = 'linked'; }
    async evaluate(options) {
        if (this.#status === 'evaluated') return;
        if (this.#status !== 'linked') throw moduleError('ERR_VM_MODULE_STATUS', 'Module status must be one of linked, evaluated, or errored');
        this.#status = 'evaluating';
        try {
            await this[kEvaluate]();
            this.#status = 'evaluated';
        } catch (e) {
            this.#status = 'errored';
            this.#error = e;
            throw e;
        }
    }
}
function moduleError(code, message) { return Object.assign(new Error(message), { code }); }

/// A module whose exports the program sets itself.
class SyntheticModule extends Module {
    #run;
    constructor(exportNames, evaluateCallback, options) {
        super(options);
        this.#run = evaluateCallback;
        this.link();  // it imports nothing
        const values = this[kValues] = Object.create(null);
        this[kNamespace] = Object.create(null, { [Symbol.toStringTag]: { value: 'Module' } });
        for (const name of exportNames) {
            values[name] = undefined;
            Object.defineProperty(this[kNamespace], name, { get: () => values[name], enumerable: true });
        }
    }
    setExport(name, value) {
        if (!(name in this[kValues])) throw new ReferenceError(`Export '${name}' is not defined in module`);
        this[kValues][name] = value;
    }
    [kEvaluate]() { return this.#run.call(this); }
}
/// Not here yet: the loader links a module's imports itself and takes no linker from the program.
class SourceTextModule extends Module {
    constructor(code, options) {
        super(options);
        refuse();
        throw require('internal/errors').notImplemented('vm.SourceTextModule');
    }
}

function runInThisContext(code, options) { return new Script(code, options).runInThisContext(); }
function runInContext(code, context, options) { return runCode(code, context); }
function runInNewContext(code, sandbox, options) { return runCode(code, createContext(sandbox === undefined ? {} : sandbox)); }

function compileFunction(code, params = [], options = {}) {
    refuse();
    const fn = allowed(() => new Function(...params, String(code)));
    if (options.contextExtensions && options.contextExtensions.length) {
        const ext = Object.assign({}, ...options.contextExtensions);
        createContext(ext);
        return function (...args) { return runIn.call(this, ext[kContext], `(${fn.toString()})`).apply(this, args); };
    }
    return fn;
}

const constants = { USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol('vm_dynamic_import_main_context_default'), DONT_CONTEXTIFY: Symbol('vm_context_no_contextify') };

module.exports = {
    Script, createScript, Module, SourceTextModule, SyntheticModule, createContext, isContext, runInThisContext, runInContext, runInNewContext, compileFunction, constants,
    measureMemory: () => Promise.reject(Object.assign(new Error('vm.measureMemory is not supported'), { code: 'ERR_NOT_SUPPORTED' })),
};
