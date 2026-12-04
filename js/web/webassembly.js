// WebAssembly: the JavaScript API of the WebAssembly standard, on libwasm (native.wasm; src/native/natives_wasm.cpp).
// The engine's objects are handles. Each has one JavaScript object: the handle's key finds it again, so that a memory,
// a table, a global or a function that comes out a second time is the same object.
'use strict';

const N = native.wasm;

class CompileError extends Error {}
class LinkError extends Error {}
class RuntimeError extends Error {}
for (const C of [CompileError, LinkError, RuntimeError])
    Object.defineProperty(C.prototype, 'name', { value: C.name, writable: true, configurable: true, enumerable: false });

const handles = new WeakMap();   // a JavaScript object of this file -> its handle
const live = new Map();          // key -> WeakRef of the JavaScript object
const gone = new FinalizationRegistry((key) => {
    const ref = live.get(key);
    if (ref && !ref.deref()) live.delete(key);
});
const kFunction = 0, kTable = 1, kMemory = 2, kGlobal = 3;

// A memory grew (the program itself may have grown it): the buffer it gave out is detached, as the standard has it.
N.init(CompileError, LinkError, RuntimeError, (key) => {
    const ref = live.get(key);
    const memory = ref && ref.deref();
    if (memory) dropBuffer(memory);
});

function adopt(object, handle) {
    const key = N.key(handle);
    handles.set(object, handle);
    live.set(key, new WeakRef(object));
    gone.register(object, key);
    return object;
}

function handleOf(object, Class, who) {
    const handle = object instanceof Class ? handles.get(object) : undefined;
    if (!handle) throw new TypeError(`${who}: the receiver is not a ${Class.name}`);
    return handle;
}

/// The handle of a funcref value from JavaScript: null, or a function that WebAssembly exported.
function funcHandle(value, who) {
    if (value === null) return null;
    const handle = typeof value === 'function' ? handles.get(value) : undefined;
    if (!handle) throw new TypeError(`${who}: a funcref must be null or a function that WebAssembly exported`);
    return handle;
}

function makeFunction(handle) {
    const call = N.callable(handle);
    if (!N.funcrefs(handle)) return call;
    // The type has a funcref: functions go in as handles and come out as handles.
    const out = (r) => (r !== null && typeof r === 'object' && N.isFunction(r) ? fromHandle(kFunction, r) : r);
    const f = function (...args) {
        for (let i = 0; i < args.length; i++)
            if (typeof args[i] === 'function') args[i] = handles.get(args[i]) ?? args[i];
        const r = call(...args);
        return Array.isArray(r) ? r.map(out) : out(r);
    };
    Object.defineProperty(f, 'name', { value: call.name, configurable: true });
    Object.defineProperty(f, 'length', { value: call.length, configurable: true });
    return f;
}

function fromHandle(kind, handle) {
    const ref = live.get(N.key(handle));
    const have = ref && ref.deref();
    if (have) return have;
    switch (kind) {
        case kFunction: return adopt(makeFunction(handle), handle);
        case kTable: return adopt(Object.create(Table.prototype), handle);
        case kMemory: return adopt(Object.create(Memory.prototype), handle);
        default: return adopt(Object.create(Global.prototype), handle);
    }
}

function toBytes(source, who) {
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) return source;
    throw new TypeError(`${who}: the first argument must be an ArrayBuffer or a view of one`);
}

function descriptor(value, who) {
    if (value === null || typeof value !== 'object') throw new TypeError(`${who}: the descriptor must be an object`);
    return value;
}

function size(value, name, who, optional) {
    if (value === undefined) {
        if (optional) return -1;
        throw new TypeError(`${who}: the descriptor needs '${name}'`);
    }
    const n = Number(value);
    if (!(n >= 0 && n <= 0xffffffff)) throw new TypeError(`${who}: '${name}' must be a count below 2^32`);
    return Math.trunc(n);
}

// ---- Module ----

class Module {
    constructor(bytes) {
        handles.set(this, N.compile(toBytes(bytes, 'WebAssembly.Module()')));
    }
    static imports(module) {
        const list = N.moduleImports(handleOf(module, Module, 'WebAssembly.Module.imports()'));
        const out = [];
        for (let i = 0; i < list.length; i += 3) out.push({ module: list[i], name: list[i + 1], kind: list[i + 2] });
        return out;
    }
    static exports(module) {
        const list = N.moduleExports(handleOf(module, Module, 'WebAssembly.Module.exports()'));
        const out = [];
        for (let i = 0; i < list.length; i += 2) out.push({ name: list[i], kind: list[i + 1] });
        return out;
    }
    static customSections(module, name) {
        if (name === undefined) throw new TypeError('WebAssembly.Module.customSections(): the section name is missing');
        return N.customSections(handleOf(module, Module, 'WebAssembly.Module.customSections()'), String(name));
    }
}

// ---- Instance ----

const instanceExports = new WeakMap();

function instantiate(module, importObject) {
    const handle = handleOf(module, Module, 'WebAssembly.Instance()');
    const wants = N.moduleImports(handle);
    if (importObject !== undefined && (importObject === null || (typeof importObject !== 'object' && typeof importObject !== 'function')))
        throw new TypeError('WebAssembly.Instance(): the imports must be an object');
    if (wants.length && importObject === undefined)
        throw new TypeError('WebAssembly.Instance(): the module has imports, and no imports object was given');
    const values = [];
    for (let i = 0; i < wants.length; i += 3) {
        const from = wants[i], name = wants[i + 1], kind = wants[i + 2];
        const space = importObject[from];
        if (space === null || (typeof space !== 'object' && typeof space !== 'function'))
            throw new TypeError(`WebAssembly.Instance(): import module '${from}' must be an object`);
        const value = space[name];
        if (kind === 'function') {
            if (typeof value !== 'function') throw new LinkError(`import ${from}:${name} must be a function`);
            values.push(handles.get(value) ?? value);
        } else if (kind === 'memory') {
            if (!(value instanceof Memory)) throw new LinkError(`import ${from}:${name} must be a WebAssembly.Memory`);
            values.push(handles.get(value));
        } else if (kind === 'table') {
            if (!(value instanceof Table)) throw new LinkError(`import ${from}:${name} must be a WebAssembly.Table`);
            values.push(handles.get(value));
        } else if (value instanceof Global) {
            values.push(handles.get(value));
        } else {
            values.push(typeof value === 'function' ? handles.get(value) ?? value : value);
        }
    }
    const out = N.instantiate(handle, values);
    const exports = Object.create(null);
    for (let i = 0; i < out.length; i += 3) exports[out[i]] = fromHandle(out[i + 1], out[i + 2]);
    return Object.freeze(exports);
}

class Instance {
    constructor(module, importObject) {
        instanceExports.set(this, instantiate(module, importObject));
    }
    get exports() {
        const exports = instanceExports.get(this);
        if (!exports) throw new TypeError('WebAssembly.Instance.exports: the receiver is not an Instance');
        return exports;
    }
}

// ---- Memory ----

const buffers = new WeakMap();  // memory -> the buffer it gave out

function dropBuffer(memory) {
    const had = buffers.get(memory);
    if (!had) return;
    buffers.delete(memory);
    had.transfer(0);  // detaches it
}

class Memory {
    constructor(desc) {
        const who = 'WebAssembly.Memory()';
        descriptor(desc, who);
        if (desc.shared) throw new TypeError(`${who}: shared memories are not supported`);
        adopt(this, N.memoryNew(size(desc.initial, 'initial', who), size(desc.maximum, 'maximum', who, true)));
    }
    get buffer() {
        let had = buffers.get(this);
        if (!had) buffers.set(this, had = N.memoryBuffer(handleOf(this, Memory, 'WebAssembly.Memory.buffer')));
        return had;
    }
    grow(delta) {
        const who = 'WebAssembly.Memory.grow()';
        return N.memoryGrow(handleOf(this, Memory, who), size(delta, 'delta', who));
    }
}

// ---- Table ----

const tableKinds = new WeakMap();

function tableKind(table, handle) {
    let kind = tableKinds.get(table);
    if (kind === undefined) tableKinds.set(table, kind = N.tableFuncs(handle));
    return kind;
}

class Table {
    constructor(desc, value) {
        const who = 'WebAssembly.Table()';
        descriptor(desc, who);
        const element = String(desc.element);
        if (element !== 'anyfunc' && element !== 'externref') throw new TypeError(`${who}: 'element' must be 'anyfunc' or 'externref'`);
        const funcs = element === 'anyfunc';
        const first = funcs ? funcHandle(value === undefined ? null : value, who) : value;
        adopt(this, N.tableNew(element, size(desc.initial, 'initial', who), size(desc.maximum, 'maximum', who, true), first));
        tableKinds.set(this, funcs);
    }
    get length() {
        return N.tableSize(handleOf(this, Table, 'WebAssembly.Table.length'));
    }
    get(index) {
        const who = 'WebAssembly.Table.get()';
        const handle = handleOf(this, Table, who);
        const value = N.tableGet(handle, size(index, 'index', who));
        return value !== null && tableKind(this, handle) ? fromHandle(kFunction, value) : value;
    }
    set(index, value) {
        const who = 'WebAssembly.Table.set()';
        const handle = handleOf(this, Table, who);
        const at = size(index, 'index', who);
        N.tableSet(handle, at, tableKind(this, handle) ? funcHandle(value === undefined ? null : value, who) : value);
    }
    grow(delta, value) {
        const who = 'WebAssembly.Table.grow()';
        const handle = handleOf(this, Table, who);
        const by = size(delta, 'delta', who);
        return N.tableGrow(handle, by, tableKind(this, handle) ? funcHandle(value === undefined ? null : value, who) : value);
    }
}

// ---- Global ----

const globalTypes = new WeakMap();

function globalType(global, handle) {
    let type = globalTypes.get(global);
    if (!type) globalTypes.set(global, type = N.globalType(handle));
    return type;
}

class Global {
    constructor(desc, value) {
        const who = 'WebAssembly.Global()';
        descriptor(desc, who);
        const type = String(desc.value);
        const funcs = type === 'anyfunc' || type === 'funcref';
        adopt(this, N.globalNew(type, !!desc.mutable, funcs ? funcHandle(value === undefined ? null : value, who) : value));
    }
    get value() {
        const handle = handleOf(this, Global, 'WebAssembly.Global.value');
        const value = N.globalGet(handle);
        return value !== null && globalType(this, handle)[0] === 'anyfunc' ? fromHandle(kFunction, value) : value;
    }
    set value(value) {
        const who = 'WebAssembly.Global.value';
        const handle = handleOf(this, Global, who);
        N.globalSet(handle, globalType(this, handle)[0] === 'anyfunc' ? funcHandle(value, who) : value);
    }
    valueOf() {
        return this.value;
    }
}

// ---- the namespace ----

const WebAssembly = {};
const members = {
    Module, Instance, Memory, Table, Global, CompileError, LinkError, RuntimeError,
    validate(bytes) {
        return N.validate(toBytes(bytes, 'WebAssembly.validate()'));
    },
    compile(bytes) {
        try {
            return Promise.resolve(new Module(bytes));
        } catch (error) {
            return Promise.reject(error);
        }
    },
    instantiate(source, importObject) {
        try {
            if (source instanceof Module) return Promise.resolve(new Instance(source, importObject));
            const module = new Module(source);
            return Promise.resolve({ module, instance: new Instance(module, importObject) });
        } catch (error) {
            return Promise.reject(error);
        }
    },
    async compileStreaming(source) {
        return new Module(await (await source).arrayBuffer());
    },
    async instantiateStreaming(source, importObject) {
        const module = new Module(await (await source).arrayBuffer());
        return { module, instance: new Instance(module, importObject) };
    },
};
for (const name of Object.keys(members))
    Object.defineProperty(WebAssembly, name, { value: members[name], writable: true, configurable: true, enumerable: false });
Object.defineProperty(WebAssembly, Symbol.toStringTag, { value: 'WebAssembly', configurable: true });
for (const C of [Module, Instance, Memory, Table, Global])
    Object.defineProperty(C.prototype, Symbol.toStringTag, { value: `WebAssembly.${C.name}`, configurable: true });

module.exports = { WebAssembly };
