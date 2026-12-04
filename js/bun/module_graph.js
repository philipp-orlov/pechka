// Bun.ModuleGraph: modules loaded apart from the program's own. A graph has its own instance of each file it
// imports; the global object is shared, and `globals` are more names in the scope of the graph's modules.
'use strict';

const { makeError } = require('internal/errors');
const loader = require('internal/loader');

let storage = null;  // the AsyncLocalStorage that holds the graph whose code runs: made with the first graph
const kState = new WeakMap();
const identRe = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/// How node's argument errors name a value that was received.
function received(v) {
    if (v === null || v === undefined) return `Received ${v}`;
    if (typeof v === 'function') return `Received function ${v.name}`;
    if (typeof v === 'object') return v.constructor && v.constructor.name ? `Received an instance of ${v.constructor.name}` : 'Received an object';
    return `Received type ${typeof v} (${require('node/util').inspect(v)})`;
}
function invalid(name, type, v) {
    return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The ${name} must be of type ${type}. ${received(v)}`);
}

function stateOf(graph, method) {
    const s = kState.get(graph);
    if (s === undefined) throw makeError(TypeError, 'ERR_INVALID_THIS', `Can only call ModuleGraph.${method} on instances of ModuleGraph`);
    return s;
}
function live(s) {
    if (s.disposed) throw makeError(Error, 'ERR_INVALID_STATE', 'ModuleGraph has been disposed');
}

/// An error nothing caught, in code that a graph with `onError` started: the graph hears of it, not the process.
function watchErrors() {
    const next = internal.onUncaught;
    internal.onUncaught = (e) => {
        const graph = storage.getStore();
        const s = graph !== undefined ? kState.get(graph) : undefined;
        if (s === undefined || s.onError === undefined || s.disposed) return next(e);
        try { s.onError.call(undefined, e, 'uncaughtException'); } catch (e2) { next(e2); }
    };
}

class ModuleGraph {
    constructor(options) {
        const s = { registry: new Map(), params: loader.scriptParams, globals: undefined, values: [], onError: undefined, disposed: false };
        if (options !== undefined) {
            if (options === null || typeof options !== 'object') throw invalid('"options" argument', 'object', options);
            const { globals, onError } = options;
            if (globals !== undefined) {
                if (globals === null || typeof globals !== 'object') throw invalid('"options.globals" property', 'object', globals);
                const names = Object.keys(globals).filter((k) => identRe.test(k));
                s.params = loader.scriptParams.concat(names);
                s.globals = {};
                for (const k of names) s.values.push(s.globals[k] = globals[k]);
            }
            if (onError !== undefined) {
                if (typeof onError !== 'function') throw invalid('"options.onError" property', 'function', onError);
                s.onError = onError;
            }
        }
        if (storage === null) {
            storage = new (require('node/async_hooks').AsyncLocalStorage)();
            watchErrors();
        }
        kState.set(this, s);
    }
    static get current() { return storage === null ? undefined : storage.getStore(); }
}

const methods = {
    /// The module's namespace; the graph loads its own instance of the file and of what it imports.
    import(specifier) {
        const s = stateOf(this, 'import');
        try {
            live(s);
            if (typeof specifier !== 'string') throw invalid('"specifier" argument', 'string', specifier);
            return storage.run(this, () => loader.importInGraph(s, specifier));
        } catch (e) {
            return Promise.reject(e);
        }
    },
    dispose() {
        const s = stateOf(this, 'dispose');
        s.disposed = true;
        s.registry.clear();
    },
    /// Calls `fn` with this graph as ModuleGraph.current, also in what `fn` starts.
    run(fn, ...args) {
        const s = stateOf(this, 'run');
        live(s);
        if (typeof fn !== 'function') throw invalid('"fn" argument', 'function', fn);
        return storage.run(this, () => fn.apply(undefined, args));
    },
};
for (const name of Object.keys(methods)) Object.defineProperty(ModuleGraph.prototype, name, { value: methods[name], writable: true, enumerable: true, configurable: true });
Object.defineProperty(ModuleGraph.prototype, Symbol.dispose, { value: methods.dispose, writable: true, enumerable: false, configurable: true });
Object.defineProperty(ModuleGraph.prototype, Symbol.toStringTag, { value: 'ModuleGraph', configurable: true });

// Bun shows the members of the prototype.
if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
internal.inspectForms.set(ModuleGraph.prototype, () => ({ import: methods.import, dispose: methods.dispose, run: methods.run, '[Symbol(Symbol.dispose)]': methods.dispose }));

module.exports = { ModuleGraph };
