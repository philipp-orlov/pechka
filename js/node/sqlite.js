// node:sqlite on libsql (native.sqlite, the natives of bun:sqlite): DatabaseSync and StatementSync. The engine has no
// user functions, sessions, authorizer, extensions or serialized images: those methods throw.
'use strict';
const { makeError } = require('internal/errors');
const diagnostics = require('internal/diagnostics');

const ns = native.sqlite;
const counts = new Float64Array(ns.counts().buffer);  // changes, last insert rowid: see bun/sqlite.js

const kErrcode = {
    SQLITE_ERROR: 1, SQLITE_BUSY: 5, SQLITE_READONLY: 8, SQLITE_INTERRUPT: 9, SQLITE_CANTOPEN: 14, SQLITE_CONSTRAINT: 19,
    SQLITE_MISMATCH: 20, SQLITE_RANGE: 25, SQLITE_CONSTRAINT_CHECK: 275, SQLITE_CONSTRAINT_FOREIGNKEY: 787,
    SQLITE_CONSTRAINT_NOTNULL: 1299, SQLITE_CONSTRAINT_PRIMARYKEY: 1555, SQLITE_CONSTRAINT_UNIQUE: 2067,
};
const kErrstr = {
    1: 'SQL logic error', 5: 'database is locked', 8: 'attempt to write a readonly database', 9: 'interrupted',
    14: 'unable to open database file', 19: 'constraint failed', 20: 'datatype mismatch', 25: 'column index out of range',
};

function sqliteError(message, errcode) {
    const e = new Error(message);
    Object.defineProperty(e, 'code', { value: 'ERR_SQLITE_ERROR', writable: true, configurable: true });
    e.errcode = errcode;
    e.errstr = kErrstr[errcode & 0xff] || 'unknown error';
    return e;
}
/// A native call; what it threw as node:sqlite's error (the native's message is SQLite's code, \x01, the text).
function call(fn, ...args) {
    try {
        return fn(...args);
    } catch (e) {
        const m = e && typeof e.message === 'string' ? e.message : '';
        const sep = m.indexOf('\x01');
        if (sep < 0) throw e;
        throw sqliteError(m.slice(sep + 1), kErrcode[m.slice(0, sep)] || kErrcode[m.slice(0, sep).split('_').slice(0, 2).join('_')] || 1);
    }
}
const invalidState = (message) => makeError(Error, 'ERR_INVALID_STATE', message);
const invalidArg = (message) => makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message);
const unsupported = (what) => makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', `${what} is not supported by pechka's SQL engine`);

/// The parameters of a statement in SQLite's numbering: `names[i]` is the name of parameter i + 1 ("$a", ":a", "@a"),
/// or null for a "?". Strings, quoted names and comments are passed over.
function parametersOf(sql) {
    const names = [];
    const spans = [];  // [start, end, index] of each parameter in the text
    const ends = [];  // where each statement ends
    let code = false;  // whether the statement has more than comments
    for (let i = 0; i < sql.length; i++) {
        const c = sql[i];
        if (c === ';') {
            if (code) ends.push(i + 1);
            code = false;
        } else if (!/\s/.test(c) && !(c === '-' && sql[i + 1] === '-') && !(c === '/' && sql[i + 1] === '*')) code = true;
        if (c === "'" || c === '"' || c === '`') {
            for (i++; i < sql.length && (sql[i] !== c || sql[++i] === c); i++);
            i--;
        } else if (c === '[') {
            i = sql.indexOf(']', i);
            if (i < 0) break;
        } else if (c === '-' && sql[i + 1] === '-') {
            i = sql.indexOf('\n', i);
            if (i < 0) break;
        } else if (c === '/' && sql[i + 1] === '*') {
            i = sql.indexOf('*/', i + 2);
            if (i < 0) break;
            i++;
        } else if (c === '?' || c === '$' || c === ':' || c === '@') {
            let j = i + 1;
            while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
            if (c !== '?' && j === i + 1) continue;
            const text = sql.slice(i, j);
            let index;
            if (c === '?') index = j > i + 1 ? Number(text.slice(1)) - 1 : names.length;
            else if ((index = names.indexOf(text)) < 0) index = names.length;
            while (names.length <= index) names.push(null);
            if (c !== '?') names[index] = text;
            spans.push([i, j, index]);
            i = j - 1;
        }
    }
    if (code) ends.push(sql.length);
    return { names, spans, ends };
}

/// The statements of a text. Those in the body of a trigger stay with it.
function statementsOf(sql) {
    const out = [];
    let at = 0;
    for (const end of parametersOf(sql).ends) {
        const text = sql.slice(at, end);
        if (end < sql.length && /^\s*create\s+(?:temp\w*\s+)?trigger\b/i.test(text) && !/\bend\s*;$/i.test(text)) continue;
        out.push(text);
        at = end;
    }
    return out;
}

/// Runs a query, and says on the channel what ran and how long it took. (SQL that did not compile has not run.)
function published(database, sql, run) {
    const start = process.hrtime.bigint();
    const publish = () => diagnostics.publish('sqlite.db.query', { sql: sql.trimStart(), database, duration: Number(process.hrtime.bigint() - start) });
    let result;
    try { result = run(); } catch (e) {
        if (e.errcode !== 1) publish();
        throw e;
    }
    publish();
    return result;
}

/// A bound value as SQL text (for expandedSQL).
function literal(v) {
    if (v === null || v === undefined || v !== v) return 'NULL';
    if (typeof v === 'number') return real(v);
    if (typeof v === 'string') return "'" + v.replace(/'/g, "''") + "'";
    if (ArrayBuffer.isView(v)) return "x'" + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex') + "'";
    return String(v);
}

/// A floating-point number as SQLite writes it: 15 digits, and always a point.
function real(v) {
    if (v === Infinity || v === -Infinity) return v < 0 ? '-Inf' : 'Inf';
    if (v === 0) return '0.0';
    let [digits, exponent] = v.toExponential(14).split('e');
    exponent = Number(exponent);
    if (exponent < -4 || exponent > 14) {
        digits = digits.replace(/0+$/, '').replace(/\.$/, '.0');
        return digits + 'e' + (exponent < 0 ? '-' : '+') + String(Math.abs(exponent)).padStart(2, '0');
    }
    const text = String(Number(v.toPrecision(15)).toFixed(14 - exponent)).replace(/(\.\d*?)0+$/, '$1');
    return text.endsWith('.') ? text + '0' : text.includes('.') ? text : text + '.0';
}

let making = false;  // only prepare() makes a StatementSync

class StatementSync {
    #db; #id; #sql; #parameters; #bound = [];
    #bigInts; #arrays; #bare; #unknown;
    constructor(db, id, sql, options) {
        if (!making) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
        this.#db = db;
        this.#id = id;
        this.#sql = sql;
        this.#parameters = parametersOf(sql);
        this.#bigInts = options.readBigInts;
        this.#arrays = options.returnArrays;
        this.#bare = options.allowBareNamedParameters;
        this.#unknown = options.allowUnknownNamedParameters;
    }
    get sourceSQL() { return this.#sql; }
    get expandedSQL() {
        let out = '', at = 0;
        for (const [start, end, index] of this.#parameters.spans) {
            out += this.#sql.slice(at, start) + literal(this.#bound[index]);
            at = end;
        }
        return out + this.#sql.slice(at);
    }
    /// The call's arguments as one value for each parameter: an object first names some, the rest fill the others in order.
    #bind(args) {
        const names = this.#parameters.names;
        const values = [];
        let next = 0;
        const first = args[0];
        if (first !== null && typeof first === 'object' && !ArrayBuffer.isView(first)) {
            next = 1;
            for (const key of Object.keys(first)) {
                let index = names.indexOf(key);
                if (index < 0 && this.#bare) index = names.findIndex((n) => n !== null && n.slice(1) === key);
                if (index < 0) {
                    if (this.#unknown) continue;
                    throw invalidState(`Unknown named parameter '${key}'`);
                }
                values[index] = checked(first[key], index);
            }
        }
        let slot = 0;
        for (; next < args.length; next++) {
            while (slot < names.length && (names[slot] !== null || slot in values)) slot++;
            if (slot >= names.length) throw sqliteError('column index out of range', 25);
            values[slot] = checked(args[next], slot);
        }
        for (let i = 0; i < names.length; i++) if (!(i in values)) values[i] = null;
        this.#bound = values;
        return values.length ? values : null;
    }
    #step(args, mode) {
        if (!this.#db.isOpen) throw invalidState('statement has been finalized');
        const params = this.#bind(args);
        const run = () => call(ns.step, this.#id, params, mode, this.#bigInts);
        return diagnostics.wants('sqlite.db.query') ? published(this.#db, this.expandedSQL, run) : run();
    }
    #row(row) { return this.#arrays ? row : Object.setPrototypeOf(row, null); }
    run(...args) {
        this.#step(args, 0);
        return { changes: counts[0], lastInsertRowid: counts[1] };
    }
    get(...args) {
        const rows = this.#step(args, this.#arrays ? 2 : 1);
        return rows.length ? this.#row(rows[0]) : undefined;
    }
    all(...args) {
        const rows = this.#step(args, this.#arrays ? 2 : 1);
        for (let i = 0; i < rows.length; i++) rows[i] = this.#row(rows[i]);
        return rows;
    }
    iterate(...args) {
        const rows = this.all(...args);
        let i = 0;
        const iterator = Object.create(typeof Iterator === 'function' ? Iterator.prototype : Object.prototype);
        iterator.next = () => (i < rows.length ? { done: false, value: rows[i++] } : { done: true, value: null });
        iterator.return = () => { i = rows.length; return { done: true, value: null }; };
        return iterator;
    }
    columns() {
        if (!this.#db.isOpen) throw invalidState('statement has been finalized');
        // (The engine gives the names of the result's columns, not where each comes from.)
        return call(ns.columns, this.#id).map((name) => Object.assign(Object.create(null), { column: null, database: null, name, table: null, type: null }));
    }
    setReadBigInts(enabled) { this.#bigInts = flag('readBigInts', enabled); }
    setReturnArrays(enabled) { this.#arrays = flag('returnArrays', enabled); }
    setAllowBareNamedParameters(enabled) { this.#bare = flag('allowBareNamedParameters', enabled); }
    setAllowUnknownNamedParameters(enabled) { this.#unknown = flag('enabled', enabled); }
}

function flag(name, value) {
    if (typeof value !== 'boolean') throw invalidArg(`The "${name}" argument must be a boolean.`);
    return value;
}
function checked(value, index) {
    if (value === null || typeof value === 'number' || typeof value === 'string' || ArrayBuffer.isView(value)) return value;
    if (typeof value === 'bigint') return value;
    throw invalidArg(`Provided value cannot be bound to SQLite parameter ${index + 1}.`);
}

/// db.createTagStore(): statements written as tagged templates, each kept by its text.
class SQLTagStore {
    #db; #cache = new Map(); #capacity;
    constructor(db, capacity) { this.#db = db; this.#capacity = capacity; }
    #statement(strings) {
        const sql = strings.join('?');
        let s = this.#cache.get(sql);
        if (s) this.#cache.delete(sql);
        else s = this.#db.prepare(sql);
        this.#cache.set(sql, s);
        if (this.#cache.size > this.#capacity) this.#cache.delete(this.#cache.keys().next().value);
        return s;
    }
    run(strings, ...values) { return this.#statement(strings).run(...values); }
    get(strings, ...values) { return this.#statement(strings).get(...values); }
    all(strings, ...values) { return this.#statement(strings).all(...values); }
    iterate(strings, ...values) { return this.#statement(strings).iterate(...values); }
    clear() { this.#cache.clear(); }
    get size() { return this.#cache.size; }
    get capacity() { return this.#capacity; }
    get db() { return this.#db; }
}

class DatabaseSync {
    #path; #handle = 0; #options;
    constructor(path, options = {}) {
        if (path instanceof URL) path = require('node/url').fileURLToPath(path);
        else if (path instanceof Uint8Array) path = Buffer.from(path).toString();
        if (typeof path !== 'string' || path.includes('\0')) throw invalidArg('The "path" argument must be a string, Uint8Array, or URL without null bytes.');
        if (options === null || typeof options !== 'object') throw invalidArg('The "options" argument must be an object.');
        this.#path = path;
        this.#options = {
            readOnly: Boolean(options.readOnly), readBigInts: Boolean(options.readBigInts), returnArrays: Boolean(options.returnArrays),
            allowBareNamedParameters: options.allowBareNamedParameters !== false,
            allowUnknownNamedParameters: Boolean(options.allowUnknownNamedParameters),
        };
        if (options.open !== false) this.open();
    }
    #id() {
        if (this.#handle === 0) throw invalidState('database is not open');
        return this.#handle;
    }
    get isOpen() { return this.#handle !== 0; }
    get isTransaction() { return ns.inTransaction(this.#id()); }
    open() {
        if (this.#handle !== 0) throw invalidState('database is already open');
        this.#handle = call(ns.open, this.#path === ':memory:' ? '' : this.#path, this.#options.readOnly, !this.#options.readOnly);
    }
    close() {
        ns.close(this.#id());
        this.#handle = 0;
    }
    [Symbol.dispose]() { if (this.#handle !== 0) this.close(); }
    location(dbName) {
        this.#id();
        return this.#path === ':memory:' || this.#path === '' ? null : require('node/path').resolve(this.#path);
    }
    exec(sql) {
        const id = this.#id();
        if (typeof sql !== 'string') throw invalidArg('The "sql" argument must be a string.');
        if (!diagnostics.wants('sqlite.db.query')) call(ns.exec, id, sql, null);
        else for (const text of statementsOf(sql)) {
            published(this, text, () => call(ns.exec, id, text, null));
        }
    }
    prepare(sql) {
        const id = this.#id();
        if (typeof sql !== 'string') throw invalidArg('The "sql" argument must be a string.');
        const [stmt] = call(ns.prepare, id, sql);
        making = true;
        try { return new StatementSync(this, stmt, sql, this.#options); } finally { making = false; }
    }
    createTagStore(maxSize = 1000) { return new SQLTagStore(this, maxSize); }
    enableLoadExtension(allow) { this.#id(); }
    enableDefensive(active) { this.#id(); }
    loadExtension(path) { throw invalidState('extension loading is not allowed'); }
    function(name, options, fn) { throw unsupported('A user function'); }
    aggregate(name, options) { throw unsupported('A user aggregate'); }
    createSession(options) { throw unsupported('A session'); }
    applyChangeset(changeset, options) { throw unsupported('A changeset'); }
    setAuthorizer(callback) { if (callback !== null) throw unsupported('An authorizer'); }
    serialize(dbName) { throw unsupported('serialize'); }
    deserialize(buffer, options) { throw unsupported('deserialize'); }
}

class Session {
    constructor() { throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor'); }
    changeset() {}
    patchset() {}
    close() {}
}

function backup(sourceDb, path, options) { return Promise.reject(unsupported('backup')); }

const constants = {
    SQLITE_CHANGESET_OMIT: 0, SQLITE_CHANGESET_REPLACE: 1, SQLITE_CHANGESET_ABORT: 2, SQLITE_CHANGESET_DATA: 1,
    SQLITE_CHANGESET_NOTFOUND: 2, SQLITE_CHANGESET_CONFLICT: 3, SQLITE_CHANGESET_CONSTRAINT: 4, SQLITE_CHANGESET_FOREIGN_KEY: 5,
    SQLITE_OK: 0, SQLITE_DENY: 1, SQLITE_IGNORE: 2, SQLITE_CREATE_INDEX: 1, SQLITE_CREATE_TABLE: 2, SQLITE_CREATE_TEMP_INDEX: 3,
    SQLITE_CREATE_TEMP_TABLE: 4, SQLITE_CREATE_TEMP_TRIGGER: 5, SQLITE_CREATE_TEMP_VIEW: 6, SQLITE_CREATE_TRIGGER: 7,
    SQLITE_CREATE_VIEW: 8, SQLITE_DELETE: 9, SQLITE_DROP_INDEX: 10, SQLITE_DROP_TABLE: 11, SQLITE_DROP_TEMP_INDEX: 12,
    SQLITE_DROP_TEMP_TABLE: 13, SQLITE_DROP_TEMP_TRIGGER: 14, SQLITE_DROP_TEMP_VIEW: 15, SQLITE_DROP_TRIGGER: 16,
    SQLITE_DROP_VIEW: 17, SQLITE_INSERT: 18, SQLITE_PRAGMA: 19, SQLITE_READ: 20, SQLITE_SELECT: 21, SQLITE_TRANSACTION: 22,
    SQLITE_UPDATE: 23, SQLITE_ATTACH: 24, SQLITE_DETACH: 25, SQLITE_ALTER_TABLE: 26, SQLITE_REINDEX: 27, SQLITE_ANALYZE: 28,
    SQLITE_CREATE_VTABLE: 29, SQLITE_DROP_VTABLE: 30, SQLITE_FUNCTION: 31, SQLITE_SAVEPOINT: 32, SQLITE_COPY: 0,
    SQLITE_RECURSIVE: 33,
};

module.exports = { DatabaseSync, StatementSync, Session, constants, backup };
