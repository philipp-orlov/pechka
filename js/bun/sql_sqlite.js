// The SQLite adapter of Bun.SQL (new SQL("sqlite://file.db"), ":memory:", { adapter: "sqlite" }): the queries of
// bun/sql.js on one bun:sqlite database. A query runs when it is awaited, at once: there is one connection and no pool.
'use strict';

/// The options of a SQLite database as sql.options shows them, or null when the arguments name another database.
function optionsOf(url, options) {
    if (url !== null && typeof url === 'object' && !(url instanceof URL)) { options = url; url = undefined; }
    options = options || {};
    const text = url === undefined || url === null ? undefined : String(url);
    const named = text !== undefined && (text === ':memory:' || /^(?:sqlite|file):/i.test(text));
    if (options.adapter === undefined ? !named : options.adapter !== 'sqlite') return null;
    const o = { adapter: 'sqlite' };
    if (options.url !== undefined) o.url = options.url;
    let filename = text !== undefined ? text : options.url !== undefined ? String(options.url) : ':memory:';
    filename = filename.replace(/^(?:sqlite|file):(?:\/\/)?/i, '');
    const query = filename.indexOf('?');
    const mode = query >= 0 ? filename.slice(query + 1) : '';
    if (query >= 0) filename = filename.slice(0, query);
    o.filename = options.filename !== undefined ? String(options.filename) : filename || ':memory:';
    if (/(?:^|&)mode=ro(?:&|$)/.test(mode)) o.readonly = true;
    for (const k of ['readonly', 'create', 'safeIntegers', 'strict', 'max', 'bigint', 'onconnect', 'onclose'])
        if (options[k] !== undefined) o[k] = options[k];
    return o;
}

const kChanges = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE']);

/// A value as raw() gives it: the bytes SQLite holds.
function rawValue(v) {
    if (v === null || ArrayBuffer.isView(v)) return v;
    if (typeof v === 'string') return new TextEncoder().encode(v);
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    if (Number.isInteger(v)) view.setBigInt64(0, BigInt(v), true);
    else view.setFloat64(0, v, true);
    return bytes;
}

/// The sql of a SQLite database. 'kit' is what bun/sql.js lends: makeSql, modeOf, beginArguments, and its classes.
function open(o, kit) {
    // The database opens with the first query, as Bun's: a file that cannot open is that query's error.
    let db = null, closed = false;
    const database = () => db || (db = new (require('bun/sqlite').Database)(o.filename,
        { readonly: o.readonly, create: o.create, safeIntegers: o.safeIntegers, strict: o.strict }));

    const error = (message, code) => {
        const e = new kit.SQLiteError(message);
        Object.defineProperty(e, 'name', { value: 'SQLiteError', writable: true, enumerable: true, configurable: true });
        e.code = code;
        e.errno = 0;
        return e;
    };
    /// A value to bind. (The engine's C++ cannot read a BigInt: it goes as a number.)
    const bind = (v) => {
        if (v === undefined) return null;
        if (typeof v === 'bigint') return Number(v);
        if (v instanceof kit.SQLJSONParameter) return JSON.stringify(v.value);
        if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || ArrayBuffer.isView(v)) return v;
        throw new TypeError('Binding expected string, TypedArray, boolean, number, bigint or null');
    };
    const execute = (s, mode) => {
        const text = s.text, params = s.params.map(bind);
        const command = (/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(\w+)/.exec(text) || ['', ''])[1].toUpperCase();
        const db = database();
        const stmt = db.query(text);
        if (stmt.paramsCount !== params.length) throw new Error('SQLite query expected ' + stmt.paramsCount + ' values, received ' + params.length);
        let rows = [], changes = 0, rowid = null;
        // (The columns of PRAGMA and EXPLAIN are known only when they run.)
        if (command === 'PRAGMA' || command === 'EXPLAIN' || stmt.columnNames.length !== 0) {
            rows = mode === 0 ? stmt.all(...params) : stmt.values(...params);
            if (mode === 2) rows = rows.map((r) => r.map(rawValue));
            if (kChanges.has(command)) {
                // A statement with RETURNING: a row for each change.
                changes = rows.length;
                rowid = db.query('select last_insert_rowid() as r').get().r;
            }
        } else {
            const done = stmt.run(...params);
            if (kChanges.has(command)) changes = done.changes;
            rowid = done.lastInsertRowid;
        }
        Object.setPrototypeOf(rows, kit.SQLResultArray.prototype);
        rows.count = kChanges.has(command) ? changes : rows.length;
        rows.command = command;
        rows.lastInsertRowid = rowid;
        rows.affectedRows = changes;
        return rows;
    };
    /// What runs the queries of one sql: 'ended' says that its transaction or savepoint is over.
    const runner = (scope) => {
        const run = (q, s) => {
            if (closed) return q._reject(error('Connection closed', 'ERR_SQLITE_CONNECTION_CLOSED'));
            if (scope !== null && scope.ended)
                return q._reject(error('cannot run a query after its transaction or savepoint ended', 'ERR_SQLITE_INVALID_TRANSACTION_STATE'));
            let rows;
            try {
                rows = execute(s, kit.modeOf(s));
            } catch (e) {
                if (e !== null && typeof e === 'object' && e.name === 'SQLiteError' && !(e instanceof kit.SQLiteError)) {
                    // bun:sqlite's error, as the class of Bun.SQL.
                    const mine = error(e.message, e.code);
                    mine.errno = e.errno;
                    mine.byteOffset = e.byteOffset;
                    return q._reject(mine);
                }
                return q._reject(e);
            }
            q._resolve(rows);
        };
        run.pooled = false;
        return run;
    };
    const unsupported = (message) => async () => { throw new Error(message); };
    const pool = {
        options: o,
        common: {
            reserve: unsupported("This adapter doesn't support connection reservation"),
            listen: unsupported('LISTEN/NOTIFY is not supported by this adapter (PostgreSQL only)'),
            notify() { throw new Error('LISTEN/NOTIFY is not supported by this adapter (PostgreSQL only)'); },
            beginDistributed: unsupported("This adapter doesn't support distributed transactions."),
            commitDistributed: unsupported("SQLite doesn't support distributed transactions."),
            rollbackDistributed: unsupported("SQLite doesn't support distributed transactions."),
            array() { throw new Error("SQLite doesn't support arrays"); },
        },
    };
    pool.common.distributed = pool.common.beginDistributed;
    const close = async () => {
        if (closed) return;
        closed = true;
        if (db !== null) db.close();
    };

    /// fn(inner) between 'begin' and 'commit'; 'rollback' when it throws. The inner sql has savepoint.
    const within = async (begin, commit, rollback, fn) => {
        const scope = { ended: false };
        const inner = kit.makeSql(runner(scope), pool, { close, end: close });
        let n = 0;
        inner.savepoint = async (name, body) => {
            if (typeof name === 'function') { body = name; name = ''; }
            const id = 's' + ++n + (name ? '_' + name : '');
            return within('SAVEPOINT ' + id, 'RELEASE SAVEPOINT ' + id, 'ROLLBACK TO SAVEPOINT ' + id, body);
        };
        inner.begin = inner.transaction = async () => {
            throw error('cannot call begin inside a transaction use savepoint() instead', 'ERR_SQLITE_INVALID_TRANSACTION_STATE');
        };
        try {
            await inner.unsafe(begin);
            let r = await fn(inner);
            if (Array.isArray(r)) r = await Promise.all(r);
            await inner.unsafe(commit);
            return r;
        } catch (e) {
            if (!closed) await inner.unsafe(rollback).catch(() => {});
            throw e;
        } finally {
            scope.ended = true;
        }
    };
    const sql = kit.makeSql(runner(null), pool, {
        async begin(opts, fn) {
            [opts, fn] = kit.beginArguments(opts, fn);
            return within('BEGIN' + (opts ? ' ' + opts : ''), 'COMMIT', 'ROLLBACK', fn);
        },
        async connect() { return sql; },
        close,
        end: close,
        [Symbol.asyncDispose]: close,
    });
    sql.transaction = sql.begin;
    return sql;
}

module.exports = { optionsOf, open };
