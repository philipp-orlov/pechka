// BuildMessage and ResolveMessage, Bun's errors of a build and of a specifier that names nothing. The runtime makes
// them (the loader, Bun.build, the file system router); a program cannot construct one.
'use strict';

const kCreate = Symbol('create');
const fields = new WeakMap();
function illegal() {
    const e = new TypeError('Illegal constructor');
    e.code = 'ERR_ILLEGAL_CONSTRUCTOR';
    return e;
}
/// The fields are getters of the prototype that can be listed, as in Bun; only the message can be set.
function define(Class, names) {
    for (const name of names) {
        Object.defineProperty(Class.prototype, name, { get() { return fields.get(this)?.[name]; }, enumerable: true, configurable: true });
    }
    Object.defineProperty(Class.prototype, 'message', {
        get() { return fields.get(this)?.message; },
        set(value) { const own = fields.get(this); if (own) own.message = String(value); },
        enumerable: true, configurable: true,
    });
    for (const name of ['line', 'column', 'requireStack', 'stack', 'toJSON', 'toString']) {
        const member = Object.getOwnPropertyDescriptor(Class.prototype, name);
        if (member) Object.defineProperty(Class.prototype, name, { ...member, enumerable: true });
    }
    Object.defineProperty(Class.prototype, 'name', { value: Class.name, enumerable: true, configurable: true });
    Object.defineProperty(Class.prototype, Symbol.toStringTag, { value: Class.name, configurable: true });
}

class BuildMessage extends Error {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        super();
    }
    // Zero-based, where the position counts from one.
    get line() { return this.position ? this.position.line - 1 : 0; }
    get column() { return this.position ? this.position.column - 1 : 0; }
    toJSON() { return { name: this.name, position: this.position, message: this.message, level: this.level }; }
    // (Bun keeps the first message here.)
    toString() { return `${this.name}: ${fields.get(this)?.text}`; }
    [Symbol.toPrimitive](hint) { return hint === 'number' ? null : this.toString(); }
}
define(BuildMessage, ['level', 'notes', 'position']);

class ResolveMessage extends Error {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        super();
    }
    get line() { return this.position ? this.position.line - 1 : 0; }
    get column() { return this.position ? this.position.column - 1 : 0; }
    get requireStack() { return this.code === 'MODULE_NOT_FOUND' ? [this.referrer] : undefined; }
    // (The frames of the runtime's own code say nothing to a program.)
    get stack() { return fields.has(this) ? this.toString() : undefined; }
    set stack(value) {}
    toJSON() {
        return { name: this.name, position: this.position, message: this.message, level: this.level, specifier: this.specifier,
            importKind: this.importKind, referrer: this.referrer };
    }
    // (Bun keeps the first message here.)
    toString() { return `${this.name}: ${fields.get(this)?.text}`; }
    [Symbol.toPrimitive](hint) { return hint === 'number' ? null : this.toString(); }
}
define(ResolveMessage, ['code', 'importKind', 'level', 'position', 'referrer', 'specifier']);

function buildMessage(message, level, position) {
    const e = new BuildMessage(kCreate);
    delete e.stack;
    fields.set(e, { message, text: message, level: level || 'error', position: position || null, notes: [] });
    return e;
}
/// own: code, specifier, referrer, importKind, position.
function resolveMessage(message, own) {
    const e = new ResolveMessage(kCreate);
    delete e.stack;
    fields.set(e, { message, text: message, level: 'error', position: null, ...own });
    return e;
}

/// A message as Bun's console prints it.
function print(e) {
    const position = e.position;
    if (position && position.line > 0) {
        return `${position.line} | ${position.lineText}\n${' '.repeat(String(position.line).length + 3 + position.column - 1)}^\n` +
            `${e.level === 'note' ? 'note' : 'error'}: ${e.message}\n${e.level === 'note' ? '   ' : '    '}at ${position.file}:${position.line}:${position.column}`;
    }
    if (e instanceof ResolveMessage && String(e.code).endsWith('MODULE_NOT_FOUND') && !position) {
        // A package is a bare name: 'name' or '@scope/name'.
        const isPackage = /^(@[^/]+\/)?[^./][^/]*$/.test(e.specifier);
        return `error: Cannot find ${isPackage ? 'package' : 'module'} '${e.specifier}' from '${e.referrer}'`;
    }
    return `error: ${e.message}`;
}

module.exports = { BuildMessage, ResolveMessage, buildMessage, resolveMessage, print };
