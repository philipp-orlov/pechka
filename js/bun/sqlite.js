// bun:sqlite (match-bun.md T13-05) on libsql (native.sqlite): Database (query with a statement cache, prepare, run,
// exec, transaction with deferred/immediate/exclusive and nesting by savepoints, function, aggregate, onInsert, onUpdate,
// onDelete, close), Statement (all, get, run,
// values, iterate, as, finalize, columnNames, paramsCount), SQLiteError with SQLite's codes. Files are libsql's, not
// SQLite's (match-bun.md Q2); ":memory:" is a database of its own, gone on close.
'use strict';

const ns = native.sqlite;
// The changes and the last insert rowid of the last statement run for no rows: the native writes them here.
const counts = new Float64Array(ns.counts().buffer);
const kCacheSize = 64;

class SQLiteError extends Error {
    constructor(message, code) {
        super(message);
        this.name = 'SQLiteError';
        this.code = code;
        this.errno = kErrno[code] || kErrno[code.split('_').slice(0, 2).join('_')] || 1;
        this.byteOffset = -1;
    }
}
const kErrno = { SQLITE_CANTOPEN: 14, SQLITE_ERROR: 1, SQLITE_BUSY: 5, SQLITE_READONLY: 8, SQLITE_INTERRUPT: 9, SQLITE_CONSTRAINT: 19, SQLITE_MISMATCH: 20, SQLITE_MISUSE: 21, SQLITE_RANGE: 25,
    SQLITE_CONSTRAINT_CHECK: 275, SQLITE_CONSTRAINT_FOREIGNKEY: 787, SQLITE_CONSTRAINT_NOTNULL: 1299, SQLITE_CONSTRAINT_PRIMARYKEY: 1555, SQLITE_CONSTRAINT_UNIQUE: 2067 };

/// What a native threw, as a SQLiteError when it carries one of SQLite's codes.
function sqliteError(e) {
    const m = e && typeof e.message === 'string' ? e.message : '';
    const sep = m.indexOf('\x01');
    return sep < 0 ? e : new SQLiteError(m.slice(sep + 1), m.slice(0, sep));
}
/// A native call; its error as a SQLiteError.
function call(fn, ...args) {
    try {
        return fn(...args);
    } catch (e) {
        throw sqliteError(e);
    }
}

const kBinding = 'Binding expected string, TypedArray, boolean, number, bigint or null';
const kNotParams = [Date, Map, Set, Promise, RegExp, Error, String, Number, Boolean];
const isBytes = (v) => ArrayBuffer.isView(v) || v instanceof ArrayBuffer || v instanceof SharedArrayBuffer;
/// Bun's binding forms: no arguments, one array, one object (named), or the values themselves.
function paramsOf(args) {
    if (args.length === 0) return null;
    const a = args[0];
    if (a === null || typeof a !== 'object' || isBytes(a)) return args;  // a rest parameter is an array already
    if (Array.isArray(a)) return args.length === 1 ? a : args;
    if (kNotParams.some((C) => a instanceof C)) throw new TypeError(kBinding);
    return Object.prototype.toString.call(a) === '[object Arguments]' ? Array.from(a) : a;  // what follows an object is ignored
}

// ---- functions of the program in SQL ----
const kBusy = 'This database connection is busy executing a query';
/// Runs a function of the program's for a SQL function. While it runs the connection takes no other call, and what it
/// throws comes out of the call that runs the statement (`Database._error`): the native knows only that it threw.
function callback(db, fn, args) {
    if (db._thrown !== null) throw db._thrown.value;  // the statement is ending
    db._busy++;
    try {
        return Reflect.apply(fn, undefined, args);
    } catch (e) {
        db._thrown = { value: e };
        throw e;
    } finally {
        db._busy--;
    }
}
/// A result as SQLite stores it.
function resultOf(name, safe, v) {
    switch (typeof v) {
        case 'undefined': case 'string': case 'number': case 'boolean': return v;
        case 'bigint':
            if (safe && BigInt.asIntN(64, v) !== v) throw new RangeError(`BigInt value '${v}' is out of range`);
            return v;
        case 'object': if (v === null || isBytes(v)) return v;
    }
    throw new TypeError(`User-defined function ${name}() returned an invalid value`);
}
function functionName(name) {
    if (typeof name !== 'string') throw new TypeError('Expected first argument to be a string');
    if (name === '') throw new TypeError('User-defined function name cannot be an empty string');
}
/// The native's flags for the options, each read once.
function functionFlags(db, options) {
    const read = (key) => {
        const v = options[key];
        if (v !== undefined && typeof v !== 'boolean') throw new TypeError(`Expected the "${key}" option to be a boolean`);
        return v;
    };
    const safe = read('safeIntegers') ?? db._safeIntegers, deterministic = read('deterministic'), directOnly = read('directOnly');
    return { safe, varargs: read('varargs') === true, bits: (deterministic ? 1 : 0) + (directOnly ? 2 : 0) + (safe ? 4 : 0) };
}
function parameterCount(fn) {
    const n = fn.length;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new TypeError('Expected function.length to be a non-negative integer');
    return n;
}
/// The number of arguments for the native, after SQLite's limits.
function argumentCount(name, varargs, count) {
    if (name.includes('\0')) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('name', name, 'must be a string without null bytes');
    if (Buffer.byteLength(name) > 255 || (!varargs && count > 127)) throw new SQLiteError('bad parameter or other API misuse', 'SQLITE_MISUSE');
    return varargs ? -1 : count;
}

class Statement {
    constructor(db, sql) {
        this._db = db;
        this._sql = String(sql);
        if (db._handle === 0) throw new RangeError('Cannot use a closed database');
        const [id, count] = db._call(ns.prepare, db._id(), this._sql);
        this._stmt = id;
        this.paramsCount = count;
        this._class = null;
        this._columns = null;
        this._initial = null;  // the values that prepare() was given
    }
    _step(args, mode) {
        this._db._free();
        if (this._stmt === 0) throw new Error('Statement has finalized');
        // One positional value, the common case, needs no work on the arguments.
        const a = args.length === 1 ? args[0] : undefined;
        const params = args.length === 0 ? this._initial
            : (args.length === 1 && (a === null || typeof a !== 'object')) || (args.length > 1 && !this._db._strict) ? args
            : this._db._params(paramsOf(args));
        try {
            return ns.step(this._stmt, params, mode, this._db._safeIntegers);
        } catch (e) {
            throw this._db._error(e);
        }
    }
    _wrap(row) {
        if (row === null || this._class === null) return row;
        return Object.assign(Object.create(this._class.prototype), row);
    }
    // The native makes each row's object with the shape of the statement's first row (Context::objectLike): one
    // shape for all rows, and no key looked up per row.
    all(...args) {
        const rows = this._step(args, 1);
        return this._class === null ? rows : rows.map((r) => this._wrap(r));
    }
    get(...args) { return this._wrap(this._step(args, 3)); }
    values(...args) { return this._step(args, 2); }
    run(...args) {
        this._step(args, 0);
        return { changes: counts[0], lastInsertRowid: counts[1] };
    }
    *iterate(...args) {
        const rows = this.all(...args);
        try {
            for (const row of rows) {
                yield row;
                this._db._free();
            }
        } finally {
            this._db._free();
        }
    }
    [Symbol.iterator]() { return this.iterate(); }
    as(Class) {
        this._db._free();
        this._class = typeof Class === 'function' ? Class : null;
        return this;
    }
    get columnNames() {
        this._db._free();
        if (this._columns === null) this._columns = this._db._call(ns.columns, this._stmt);
        return this._columns;
    }
    get declaredTypes() { return this.columnNames.map(() => null); }
    get columnTypes() { return this.columnNames.map(() => null); }
    get native() { return this; }
    finalize() {
        this._db._free();
        if (this._stmt !== 0) ns.finalize(this._stmt);
        this._stmt = 0;
    }
    toString() { return this._sql; }
}

/// A statement of at most four parameters (most are): `all`, `get` and `run` name them, and the values go to the
/// native as the call's own arguments. The engine makes the array of a rest parameter on every call, and the
/// `arguments` object wherever a function names it; these methods use neither. A value left out at the end and
/// `undefined` both bind NULL, so the count is what comes before the last `undefined`s. An object or an array first
/// (Bun's other binding forms), or a fifth value, takes the general way.
class FewParameters extends Statement {
    _direct(a, b, c, d, mode) {
        if (this._db._busy !== 0) this._db._free();
        if (this._stmt === 0) throw new Error('Statement has finalized');
        if (this._db._safeIntegers) mode += 8;
        try {
            if (d !== undefined) return ns.stepArgs(this._stmt, mode, a, b, c, d);
            if (c !== undefined) return ns.stepArgs(this._stmt, mode, a, b, c);
            if (b !== undefined) return ns.stepArgs(this._stmt, mode, a, b);
            if (a !== undefined) return ns.stepArgs(this._stmt, mode, a);
            return ns.stepArgs(this._stmt, mode);
        } catch (e) {
            throw this._db._error(e);
        }
    }
    all(a, b, c, d, e) {
        if (e !== undefined) return super.all(a, b, c, d, e);
        if (a !== null && typeof a === 'object') return super.all(a);
        const rows = this._direct(a, b, c, d, 1);
        return this._class === null ? rows : rows.map((r) => this._wrap(r));
    }
    get(a, b, c, d, e) {
        if (e !== undefined) return super.get(a, b, c, d, e);
        if (a !== null && typeof a === 'object') return super.get(a);
        const row = this._direct(a, b, c, d, 3);
        return this._class === null ? row : this._wrap(row);
    }
    run(a, b, c, d, e) {
        if (e !== undefined) return super.run(a, b, c, d, e);
        if (a !== null && typeof a === 'object') return super.run(a);
        this._direct(a, b, c, d, 0);
        return { changes: counts[0], lastInsertRowid: counts[1] };
    }
}
Object.defineProperty(FewParameters.prototype, 'constructor', { value: Statement, writable: true, configurable: true });
/// A statement of `db`: the class above when it has few parameters.
function statementOf(db, sql) {
    const s = new Statement(db, sql);
    return s.paramsCount <= 4 ? Object.setPrototypeOf(s, FewParameters.prototype) : s;
}

class Database {
    constructor(filename = ':memory:', options) {
        let readonly = false, create = true;
        if (typeof options === 'number') {
            readonly = (options & 1) !== 0 && (options & 2) === 0;  // SQLITE_OPEN_READONLY without READWRITE
            create = (options & 4) !== 0;
        } else if (options && typeof options === 'object') {
            readonly = Boolean(options.readonly || options.readOnly);
            create = options.create !== undefined ? Boolean(options.create) : !readonly;
            this._safeIntegers = Boolean(options.safeIntegers);
            this._strict = Boolean(options.strict);
        }
        this._safeIntegers = Boolean(this._safeIntegers);
        this._strict = Boolean(this._strict);
        this.filename = String(filename);
        this._handle = call(ns.open, this.filename === ':memory:' ? '' : this.filename, readonly, create);
        this._cache = new Map();
        this._depth = 0;
        this._busy = 0;       // the functions of the program that a statement is running
        this._thrown = null;  // { value }: what one of them threw
        this._hooks = null;   // [insert, update, delete], each a function or null
    }
    static open(filename, options) { return new Database(filename, options); }
    _id() {
        if (this._handle === 0) throw new Error('Database has closed');
        this._free();
        return this._handle;
    }
    _free() {
        if (this._busy !== 0) throw new TypeError(kBusy);
    }
    /// The error of a native call: what a function of the program threw, or SQLite's.
    _error(e) {
        const thrown = this._thrown;
        if (thrown === null) return sqliteError(e);
        this._thrown = null;
        return thrown.value;
    }
    _call(fn, ...args) {
        try {
            return fn(...args);
        } catch (e) {
            throw this._error(e);
        }
    }
    function(name, options, fn) {
        const id = this._id();
        functionName(name);
        if (arguments.length < 3) { fn = options; options = undefined; }
        if (typeof fn !== 'function') throw new TypeError('Expected last argument to be a function');
        if (options !== undefined && options !== null && typeof options !== 'object') throw new TypeError('Expected second argument to be an options object');
        const flags = functionFlags(this, options || {}), argc = argumentCount(name, flags.varargs, parameterCount(fn));
        this._call(ns.defineFunction, id, name, argc, flags.bits,
            (...args) => callback(this, () => resultOf(name, flags.safe, Reflect.apply(fn, undefined, args)), []));
        return this;
    }
    aggregate(name, options) {
        const id = this._id();
        if (typeof name !== 'string') functionName(name);
        if (options === null || typeof options !== 'object') throw new TypeError('Expected second argument to be an options object');
        functionName(name);
        const { start, step } = options, { inverse, result } = options;
        if (step === undefined || step === null) throw new TypeError('Missing required option "step"');
        for (const [key, fn] of [['step', step], ['inverse', inverse], ['result', result]])
            if (fn !== undefined && fn !== null && typeof fn !== 'function') throw new TypeError(`Expected the "${key}" option to be a function`);
        const flags = functionFlags(this, options);
        const count = Math.max(parameterCount(step) - 1, inverse ? parameterCount(inverse) - 1 : 0, 0);
        // (A step that returns undefined keeps the accumulator.)
        const move = (fn) => (...args) => {
            const next = callback(this, fn, args);
            return next === undefined ? args[0] : next;
        };
        this._call(ns.defineAggregate, id, name, argumentCount(name, flags.varargs, count), flags.bits,
            () => (typeof start === 'function' ? callback(this, start, []) : start === undefined ? null : start),
            move(step), inverse ? move(inverse) : null,
            (total) => callback(this, () => resultOf(name, flags.safe, result ? Reflect.apply(result, undefined, [total]) : total), []));
        return this;
    }
    _hook(kind) {
        this._free();
        return this._handle === 0 || this._hooks === null ? null : this._hooks[kind];
    }
    _setHook(kind, fn) {
        const id = this._id();
        if (fn !== undefined && fn !== null && typeof fn !== 'function') throw new TypeError('Expected a function or null');
        const hooks = this._hooks === null ? [null, null, null] : this._hooks.slice();
        hooks[kind] = fn ?? null;
        this._hooks = hooks.some((h) => h !== null) ? hooks : null;
        ns.setHook(id, this._hooks === null ? null : (change, table, rowid, schema) => this._changed(change, table, rowid, schema), this._safeIntegers);
    }
    /// A row was written. The hook cannot stop the statement: what it throws is an uncaught exception.
    _changed(change, table, rowid, schema) {
        const hook = this._hooks[change];
        if (hook === null) return;
        this._busy++;
        try {
            Reflect.apply(hook, this, [this, table, rowid, schema]);
        } catch (e) {
            // With no listener the process ends, after the program's own turn.
            if (process.listenerCount('uncaughtException') === 0) process.nextTick(() => { throw e; });
            else try { process.emit('uncaughtException', e, 'uncaughtException'); } catch (inner) { process.nextTick(() => { throw inner; }); }
        } finally {
            this._busy--;
        }
    }
    get onInsert() { return this._hook(0); }
    set onInsert(fn) { this._setHook(0, fn); }
    get onUpdate() { return this._hook(1); }
    set onUpdate(fn) { this._setHook(1, fn); }
    get onDelete() { return this._hook(2); }
    set onDelete(fn) { this._setHook(2, fn); }
    /// Named parameters keep their prefix unless `strict`, where `{ id }` binds `$id`, `:id` and `@id`.
    _params(p) {
        if (p === null || Array.isArray(p) || !this._strict) return p;
        const out = {};
        for (const k of Object.keys(p)) out[/^[$:@]/.test(k) ? k : '$' + k] = p[k];
        return out;
    }
    get handle() { return this._handle; }
    get inTransaction() { this._free(); return this._handle !== 0 && ns.inTransaction(this._handle); }
    query(sql) {
        const key = String(sql);
        let s = this._cache.get(key);
        if (s && s._stmt !== 0) {
            this._cache.delete(key);
            this._cache.set(key, s);
            return s;
        }
        s = statementOf(this, key);
        this._cache.set(key, s);
        if (this._cache.size > kCacheSize) {
            const oldest = this._cache.keys().next().value;
            this._cache.get(oldest).finalize();
            this._cache.delete(oldest);
        }
        return s;
    }
    prepare(sql, params) {
        // (null and undefined are no values.)
        const given = params === undefined || params === null ? null : paramsOf([params]);
        const s = statementOf(this, sql);
        if (given === null) return s;
        if (Array.isArray(params) && params.length !== s.paramsCount)
            throw new Error(`SQLite query expected ${s.paramsCount} values, received ${params.length}`);
        if (Array.isArray(given) && given.length !== s.paramsCount) return s;
        Object.setPrototypeOf(s, Statement.prototype);
        s._initial = this._params(given);
        return s;
    }
    run(sql, ...args) {
        const r = this._call(ns.exec, this._id(), String(sql), this._params(paramsOf(args)));
        return { changes: r[0], lastInsertRowid: r[1] };
    }
    exec(sql, ...args) { return this.run(sql, ...args); }
    transaction(fn) {
        const db = this;
        const make = (begin) => function (...args) {
            const nested = db._depth > 0;
            const name = `pechka_tx_${db._depth}`;
            db.run(nested ? `SAVEPOINT ${name}` : begin);
            db._depth++;
            try {
                const result = fn.apply(this, args);
                db._depth--;
                db.run(nested ? `RELEASE ${name}` : 'COMMIT');
                return result;
            } catch (e) {
                db._depth--;
                try { db.run(nested ? `ROLLBACK TO ${name}` : 'ROLLBACK'); if (nested) db.run(`RELEASE ${name}`); } catch {}
                throw e;
            }
        };
        const t = make('BEGIN');
        t.deferred = make('BEGIN DEFERRED');
        t.immediate = make('BEGIN IMMEDIATE');
        t.exclusive = make('BEGIN EXCLUSIVE');
        return t;
    }
    close(throwOnError) {
        this._free();
        if (this._handle === 0) return;
        this._hooks = null;
        for (const s of this._cache.values()) s._stmt = 0;
        this._cache.clear();
        ns.close(this._handle);
        this._handle = 0;
        void throwOnError;
    }
    [Symbol.dispose]() { this.close(); }
    serialize() { this._free(); throw new SQLiteError('serialize is not supported by this engine (libsql files)', 'SQLITE_ERROR'); }
    static deserialize() { throw new SQLiteError('deserialize is not supported by this engine (libsql files)', 'SQLITE_ERROR'); }
    loadExtension() { this._free(); throw new SQLiteError('extensions are not supported by this engine', 'SQLITE_ERROR'); }
    fileControl() { this._free(); throw new SQLiteError('fileControl is not supported by this engine', 'SQLITE_ERROR'); }
}

const constants = {
    SQLITE_OPEN_READONLY: 1, SQLITE_OPEN_READWRITE: 2, SQLITE_OPEN_CREATE: 4, SQLITE_OPEN_MEMORY: 128,
    SQLITE_OPEN_URI: 64, SQLITE_OPEN_NOMUTEX: 32768, SQLITE_OPEN_FULLMUTEX: 65536,
};

module.exports = { __esModule: true, Database, Statement, SQLiteError, constants, default: Database };
