// bun:sqlite (match-bun.md T13-05) on libsql (native.sqlite): Database (query with a statement cache, prepare, run,
// exec, transaction with deferred/immediate/exclusive and nesting by savepoints, close), Statement (all, get, run,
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
        this.errno = kErrno[code.split('_').slice(0, 2).join('_')] || 1;
        this.byteOffset = -1;
    }
}
const kErrno = { SQLITE_CANTOPEN: 14, SQLITE_ERROR: 1, SQLITE_BUSY: 5, SQLITE_READONLY: 8, SQLITE_INTERRUPT: 9, SQLITE_CONSTRAINT: 19, SQLITE_MISMATCH: 20, SQLITE_RANGE: 25 };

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

/// Bun's binding forms: no arguments, one array, one object (named), or the values themselves.
function paramsOf(args) {
    if (args.length === 0) return null;
    if (args.length === 1) {
        const a = args[0];
        if (Array.isArray(a)) return a;
        if (a !== null && typeof a === 'object' && !ArrayBuffer.isView(a) && !(a instanceof ArrayBuffer)) return a;
    }
    return args;  // a rest parameter is an array already
}

class Statement {
    constructor(db, sql) {
        this._db = db;
        this._sql = String(sql);
        const [id, count] = call(ns.prepare, db._id(), this._sql);
        this._stmt = id;
        this.paramsCount = count;
        this._class = null;
        this._columns = null;
    }
    _step(args, mode) {
        if (this._stmt === 0) throw new Error('Statement has finalized');
        // One positional value, the common case, needs no work on the arguments.
        const a = args.length === 1 ? args[0] : undefined;
        const params = args.length === 0 ? null
            : (args.length === 1 && (a === null || typeof a !== 'object')) || (args.length > 1 && !this._db._strict) ? args
            : this._db._params(paramsOf(args));
        try {
            return ns.step(this._stmt, params, mode, this._db._safeIntegers);
        } catch (e) {
            throw sqliteError(e);
        }
    }
    _wrap(row) {
        if (row === null || this._class === null) return row;
        return Object.assign(Object.create(this._class.prototype), row);
    }
    /// A function that makes a row's object from its values: made once per statement, so every row has one shape and
    /// no key is looked up per row.
    _maker() {
        if (this._make === undefined) {
            const names = this.columnNames;
            const body = 'return {' + names.map((n, i) => `${JSON.stringify(n)}: v[${i}]`).join(', ') + '};';
            this._make = names.length && new Set(names).size === names.length ? new Function('v', body) : null;
        }
        return this._make;
    }
    all(...args) {
        const make = this._maker();
        let rows;
        if (make) {
            rows = this._step(args, 2);
            for (let i = 0; i < rows.length; i++) rows[i] = make(rows[i]);
        } else {
            rows = this._step(args, 1);
        }
        return this._class === null ? rows : rows.map((r) => this._wrap(r));
    }
    get(...args) {
        const make = this._maker();
        if (!make) return this._wrap(this._step(args, 3));
        const v = this._step(args, 4);
        return this._wrap(v === null ? null : make(v));
    }
    values(...args) { return this._step(args, 2); }
    run(...args) {
        this._step(args, 0);
        return { changes: counts[0], lastInsertRowid: counts[1] };
    }
    *iterate(...args) { for (const row of this.all(...args)) yield row; }
    [Symbol.iterator]() { return this.iterate(); }
    as(Class) {
        this._class = typeof Class === 'function' ? Class : null;
        return this;
    }
    get columnNames() {
        if (this._columns === null) this._columns = call(ns.columns, this._stmt);
        return this._columns;
    }
    get declaredTypes() { return this.columnNames.map(() => null); }
    get columnTypes() { return this.columnNames.map(() => null); }
    get native() { return this; }
    finalize() {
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
        if (this._stmt === 0) throw new Error('Statement has finalized');
        if (this._db._safeIntegers) mode += 8;
        try {
            if (d !== undefined) return ns.stepArgs(this._stmt, mode, a, b, c, d);
            if (c !== undefined) return ns.stepArgs(this._stmt, mode, a, b, c);
            if (b !== undefined) return ns.stepArgs(this._stmt, mode, a, b);
            if (a !== undefined) return ns.stepArgs(this._stmt, mode, a);
            return ns.stepArgs(this._stmt, mode);
        } catch (e) {
            throw sqliteError(e);
        }
    }
    all(a, b, c, d, e) {
        if (e !== undefined) return super.all(a, b, c, d, e);
        if (a !== null && typeof a === 'object') return super.all(a);
        const make = this._maker();
        const rows = this._direct(a, b, c, d, make ? 2 : 1);
        if (make) for (let i = 0; i < rows.length; i++) rows[i] = make(rows[i]);
        return this._class === null ? rows : rows.map((r) => this._wrap(r));
    }
    get(a, b, c, d, e) {
        if (e !== undefined) return super.get(a, b, c, d, e);
        if (a !== null && typeof a === 'object') return super.get(a);
        const make = this._maker();
        if (!make) return this._wrap(this._direct(a, b, c, d, 3));
        const v = this._direct(a, b, c, d, 4);
        if (v === null) return null;
        return this._class === null ? make(v) : this._wrap(make(v));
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
    }
    static open(filename, options) { return new Database(filename, options); }
    _id() {
        if (this._handle === 0) throw new Error('Cannot use a closed database');
        return this._handle;
    }
    /// Named parameters keep their prefix unless `strict`, where `{ id }` binds `$id`, `:id` and `@id`.
    _params(p) {
        if (p === null || Array.isArray(p) || !this._strict) return p;
        const out = {};
        for (const k of Object.keys(p)) out[/^[$:@]/.test(k) ? k : '$' + k] = p[k];
        return out;
    }
    get handle() { return this._handle; }
    get inTransaction() { return this._handle !== 0 && ns.inTransaction(this._handle); }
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
        const s = statementOf(this, sql);
        void params;
        return s;
    }
    run(sql, ...args) {
        const r = call(ns.exec, this._id(), String(sql), this._params(paramsOf(args)));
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
        if (this._handle === 0) return;
        for (const s of this._cache.values()) s._stmt = 0;
        this._cache.clear();
        ns.close(this._handle);
        this._handle = 0;
        void throwOnError;
    }
    [Symbol.dispose]() { this.close(); }
    serialize() { throw new SQLiteError('serialize is not supported by this engine (libsql files)', 'SQLITE_ERROR'); }
    static deserialize() { throw new SQLiteError('deserialize is not supported by this engine (libsql files)', 'SQLITE_ERROR'); }
    loadExtension() { throw new SQLiteError('extensions are not supported by this engine', 'SQLITE_ERROR'); }
    fileControl() { throw new SQLiteError('fileControl is not supported by this engine', 'SQLITE_ERROR'); }
}

const constants = {
    SQLITE_OPEN_READONLY: 1, SQLITE_OPEN_READWRITE: 2, SQLITE_OPEN_CREATE: 4, SQLITE_OPEN_MEMORY: 128,
    SQLITE_OPEN_URI: 64, SQLITE_OPEN_NOMUTEX: 32768, SQLITE_OPEN_FULLMUTEX: 65536,
};

module.exports = { Database, Statement, SQLiteError, constants, default: Database };
