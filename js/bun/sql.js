// Bun.sql and SQL (match-bun.md T13-05c): a PostgreSQL client on node:net (TLS through node:tls after an SSLRequest),
// the frontend/backend protocol 3.0 with SCRAM-SHA-256, MD5 or clear-text passwords. A query is a promise made by a
// tagged template, sent when awaited; its parameters go as text, with Bun's types for numbers, booleans and bytes (the
// server infers the others). Results are rows as
// Bun gives them (int8 and numeric as strings, dates as Date, json parsed, bytea as Buffer) in an array with count and
// command. A pool of connections (max 10) serves the queries; begin, savepoint and reserve hold one.
'use strict';

const proto = native.proto;
proto.pgBuffers(Buffer.prototype);
const newPromise = native.promise, settle = native.settle, fail = native.fail;

// The one member of a query, a symbol: its state. A program that lists a query's members sees none, as with Bun. The
// state has target (who runs the query), strings and values (of a template), text and params (made at the start for
// a template), and flags: the bits below, and the mode from bit 5 (0 objects, 1 values, 2 raw).
const kS = Symbol('state');
const kStarted = 1, kFragment = 2, kCancelled = 4, kSimple = 8, kUnsent = 16, kModeShift = 5;

// ---- errors ----
class SQLError extends Error {
    constructor(message) { super(message); Object.defineProperty(this, 'name', { value: 'SQLError', writable: true, configurable: true }); }
}
class PostgresError extends SQLError {
    constructor(message, fields) {
        super(message);
        // Its own member that a program can list, as Bun has it.
        Object.defineProperty(this, 'name', { value: 'PostgresError', writable: true, enumerable: true, configurable: true });
        if (fields) Object.assign(this, fields);
    }
}
class MySQLError extends SQLError {}
class SQLiteError extends SQLError {}

// The members of a server's error, in Bun's order (after name and code).
const kErrorFields = { C: 'errno', D: 'detail', H: 'hint', S: 'severity', P: 'position', p: 'internalPosition',
    q: 'internalQuery', W: 'where', s: 'schema', t: 'table', c: 'column', d: 'dataType', n: 'constraint', F: 'file',
    L: 'line', R: 'routine' };
function serverError(fields) {
    const got = {};
    for (const [k, v] of fields) got[k] = v;
    const props = { code: got.C === '42601' ? 'ERR_POSTGRES_SYNTAX_ERROR' : 'ERR_POSTGRES_SERVER_ERROR' };
    for (const k in kErrorFields) {
        const v = k === 'S' && got.S === undefined ? got.V : got[k];
        if (v !== undefined) props[kErrorFields[k]] = v;
    }
    return new PostgresError(got.M === undefined ? 'Unknown error' : got.M, props);
}
function clientError(message, code) {
    return new PostgresError(message, { code });
}

// ---- values: from text, by type ----
// -20 and -1016 are int8 and int8[] with the option bigint: a BigInt for each value.
const kArrayOf = { '-1016': -20, 1000: 16, 1005: 21, 1007: 23, 1016: 20, 1021: 700, 1022: 701, 1009: 25, 1015: 1043, 1014: 1042,
    199: 114, 3807: 3802, 1231: 1700, 1182: 1082, 1115: 1114, 1185: 1184, 2951: 2950, 1001: 17, 1028: 26 };
function decodeTimestamp(text, tz) {
    let t = text.replace(' ', 'T');
    if (tz) t = t.replace(/([+-]\d\d)$/, '$1:00');  // "+00" to "+00:00"
    else t += 'Z';
    return new Date(t);
}
function decodeBytea(text) {
    if (text.startsWith('\\x')) return Buffer.from(text.slice(2), 'hex');
    return Buffer.from(text, 'latin1');
}
function decodeValue(oid, text) {
    switch (oid) {
        case 16: return text === 't';
        case 21: case 23: case 26: return Number(text);
        case 700: case 701: return text === 'NaN' ? NaN : text === 'Infinity' ? Infinity : text === '-Infinity' ? -Infinity : Number(text);
        case 114: case 3802: return JSON.parse(text);
        case 1082: return new Date(text + 'T00:00:00Z');
        case 1114: return decodeTimestamp(text, false);
        case 1184: return decodeTimestamp(text, true);
        case 17: return decodeBytea(text);
        case -20: return BigInt(text);
    }
    const element = kArrayOf[oid];
    if (element !== undefined) return parseArray(text, element);
    return text;  // int8, numeric, text, uuid and the rest
}
/// As Bun: int4[] and float4[] of a statement with parameters are typed arrays, when of one dimension with no null.
function typedArray(st, oid, v) {
    if (st.np === 0 || (oid !== 1007 && oid !== 1021) || !v.every((x) => typeof x === 'number')) return v;
    return oid === 1007 ? Int32Array.from(v) : Float32Array.from(v);
}
/// '{1,2,NULL,"a b"}' (and nested) to an array of decoded elements.
function parseArray(text, element) {
    let i = 0;
    if (text[0] === '[') i = text.indexOf('=') + 1;  // dimension information
    function list() {
        const out = [];
        i++;  // '{'
        if (text[i] === '}') { i++; return out; }
        for (;;) {
            if (text[i] === '{') out.push(list());
            else if (text[i] === '"') {
                let s = '';
                i++;
                while (text[i] !== '"') {
                    if (text[i] === '\\') i++;
                    s += text[i++];
                }
                i++;
                out.push(decodeValue(element, s));
            } else {
                let j = i;
                while (text[j] !== ',' && text[j] !== '}') j++;
                const raw = text.slice(i, j);
                i = j;
                out.push(raw === 'NULL' ? null : decodeValue(element, raw));
            }
            if (text[i] === ',') { i++; continue; }
            i++;  // '}'
            return out;
        }
    }
    return list();
}

// ---- values: to text ----
class SQLArray {
    constructor(values, type) { this.values = values; this.type = type; }
}
/// An array literal as Bun writes it: each element in quotes (the server reads it by the type it infers or the cast).
function arrayElement(v) {
    if (v === null || v === undefined) return 'NULL';
    if (Array.isArray(v)) return arrayLiteral(v);
    const s = typeof v === 'boolean' ? String(v) : String(encodeText(v));
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
function arrayLiteral(values) { return '{' + values.map(arrayElement).join(',') + '}'; }
function encodeText(v) {
    if (v instanceof Date) return v.toISOString();
    if (v instanceof ArrayBuffer) return '\\x' + Buffer.from(v).toString('hex');
    if (ArrayBuffer.isView(v)) return '\\x' + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex');
    if (typeof v === 'boolean') return v ? 't' : 'f';
    if (Array.isArray(v)) return String(v);  // as Bun: an array is no array literal without sql.array
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
}
class SQLJSONParameter {
    constructor(value) {
        this.value = value;
        this.toJSON = function toJSON() { return value; };  // its own member, as Bun's
    }
}
/// The text of a parameter that is no string, number, boolean or null.
function param(v) {
    if (v instanceof SQLArray) return arrayLiteral(v.values);
    return encodeText(v);
}

// ---- building the text of a query ----
const quoteIdent = (name) => String(name).split('.').map((p) => '"' + p.replace(/"/g, '""') + '"').join('.');
/// sql(object or array, ...columns): its rows (one object is a list of one) and the columns to take.
class SQLHelper {
    constructor(value, columns) { this.value = value; this.columns = columns; }
}
/// The text of a template whose values are all parameters, by its strings: made once for each template.
const kTexts = new WeakMap();
function allParams(values) {
    for (let k = 0; k < values.length; k++) {
        const v = values[k];
        if (typeof v === 'object' && v !== null && (v instanceof SQLHelper || v instanceof Query || v instanceof SQLArray)) return false;
    }
    return true;
}
/// The strings and values of a tagged template into text with $n, the values into params.
function build(strings, values, params) {
    let text = strings[0];
    for (let k = 0; k < values.length; k++) {
        const v = values[k];
        if (v instanceof SQLHelper) text += helperText(v, text, params);
        else if (v instanceof Query && v[kS].target === null) {
            // sql(name): an identifier. sql(5) and the like are no fragment.
            if (typeof v[kS].values !== 'string') throw new SyntaxError('Invalid query: SQL Fragment cannot be executed or was misused');
            text += quoteIdent(v[kS].values);
        } else if (v instanceof Query && v[kS].strings) {
            v[kS].flags |= kFragment;
            text += build(v[kS].strings, v[kS].values, params);
        } else {
            params.push(v);
            text += '$' + params.length + ' ';  // with the space, as Bun writes it (a result's statement shows the text)
            // As Bun: the type of sql.array is a cast in the text.
            if (v instanceof SQLArray && v.type !== undefined) {
                if (!/^[\w .]+$/.test(v.type)) throw new SyntaxError('Invalid array type: ' + v.type);
                text += '::' + v.type + '[]';
            }
        }
        text += strings[k + 1];
    }
    return text;
}
/// A helper's text, by what stands before it, as Bun: a name anywhere; a list after IN; columns and values after
/// INSERT; column = value after SET. Elsewhere it is an error.
function helperText(h, before, params) {
    const ref = (x) => { params.push(x); return '$' + params.length + ' '; };
    const rows = h.value, columns = h.columns;
    const objects = rows.length !== 0 && typeof rows[0] === 'object' && rows[0] !== null && !(rows[0] instanceof Date);
    if (/\bin\s*$/i.test(before)) {
        // No value in a list is (NULL), which nothing is in. A list of objects: the values of their one column.
        if (rows.length === 0) return '(NULL)';
        if (!objects) return '(' + rows.map(ref).join(',') + ')';
        if (columns.length !== 1) throw new SyntaxError('Cannot use WHERE IN helper with multiple columns');
        return '(' + rows.map((r) => ref(r[columns[0]])).join(',') + ')';
    }
    if (objects && /\bset\s*$/i.test(before))
        return columns.map((c) => quoteIdent(c) + ' = ' + ref(rows[0][c])).join(', ');
    if (!/\binsert\b/i.test(before)) throw new SyntaxError('Helpers are only allowed for INSERT, UPDATE and IN commands');
    if (columns.length === 0) throw new SyntaxError('Cannot INSERT with no columns');
    return '(' + columns.map(quoteIdent).join(',') + ') VALUES' +
        rows.map((r) => '(' + columns.map((c) => ref(r[c] === undefined ? null : r[c])).join(',') + ')').join(',');
}

// ---- messages ----
function frame(type, body) {
    const out = Buffer.alloc(5 + body.length);
    out[0] = type.charCodeAt(0);
    out.writeInt32BE(body.length + 4, 1);
    body.copy(out, 5);
    return out;
}
const cstr = (s) => Buffer.from(s + '\0');
function int16(n) { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; }
function int32(n) { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; }

// The commands whose count is the result's affectedRows (0 for the others), as Bun has it.
const kAffects = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'COPY']);
/// A result, as Bun's: an Array with count, command, lastInsertRowid and affectedRows, and its statement and columns
/// as getters. The statement is on a prototype of the statement's own, between the result and this class's: no
/// member of the result holds it.
const kStatement = Symbol('statement');
class SQLResultArray extends Array {
    static get [Symbol.species]() { return Array; }
    constructor() {
        super();
        this.count = null;
        this.command = null;
        this.lastInsertRowid = null;
        this.affectedRows = null;
    }
    get statement() { return this[kStatement]; }
    set statement(value) { Object.defineProperty(this, kStatement, { value, writable: true, configurable: true }); }
    get columns() { const st = this[kStatement]; return st === null ? null : st.columns; }
}
Object.defineProperty(SQLResultArray.prototype, kStatement, { value: null });
function resultPrototype(statement) {
    const proto = Object.create(SQLResultArray.prototype);
    Object.defineProperty(proto, kStatement, { value: statement });
    return proto;
}
function finishRows(rows, command, count, proto) {
    Object.setPrototypeOf(rows, proto);
    rows.count = count;
    rows.command = command;
    rows.lastInsertRowid = null;
    rows.affectedRows = kAffects.has(command) ? count : 0;
    return rows;
}
/// The types whose values the JavaScript makes (dates, arrays) come from C++ as text.
function decodeRows(st, rows, mode) {
    if (st.jsCols === null || st.jsCols.length === 0 || mode === 2) return;
    for (const row of rows)
        for (const k of st.jsCols) {
            const at = mode === 0 ? st.keys[k] : k;
            if (row[at] !== null) row[at] = typedArray(st, st.fields[k][1], decodeValue(st.fields[k][1], row[at]));
        }
}
// In a connection's queue for a statement that is described before its first query is sent.
const kPrepare = { [kS]: { flags: 0 } };
// In the place of a canceled query whose messages are sent all the same.
const kDropped = { [kS]: { flags: 0 }, _resolve() {}, _reject() {} };

// ---- one connection ----
class Connection {
    constructor(options) {
        this.options = options;
        this.sock = null;
        // Queries sent, waiting for their results; four values each: the query, its statement (null: a simple query),
        // its rows (undefined until the first) and its mode (0 objects, 1 values, 2 raw).
        this.queue = [];
        this.error = null;      // the server's error for the query at the head
        this.fields = null;     // the columns of a simple query's result, and what C++ needs to read its rows
        this.cur = null;
        this.results = null;    // the results of a simple query so far
        this.parked = null;       // the queries that wait for a statement to be described (the first asked for it)
        this.command = '';      // the command and the count of the result at the head, when the JavaScript finishes it
        this.count = 0;
        this.ready = null;      // the promise of the start
        this.closed = false;
        this.onClose = null;
        // Statements prepared on this connection, by text and parameter types: { name, fields } once described. A
        // query run again sends only Bind, Execute and Sync (no parse and plan at the server).
        this.statements = new Map();
        this.nextStatement = 0;
        this.head = 0;          // queue[head] is the query whose result comes next (the first of its four values)
        this.pending = [];      // this turn's queries for proto.pgEncode: [op, name, text, params, types, ...]
        this.flushQueued = false;
        this.flushFn = () => this.flush();
    }
    open() {
        if (this.ready) return this.ready;
        const o = this.options;
        this.ready = new Promise((resolve, reject) => {
            this.startDone = resolve;
            this.startFail = reject;
            const sock = require('node/net').connect({ host: o.hostname, port: o.port });
            this.sock = sock;
            sock.setNoDelay(true);
            const timeout = o.connectionTimeout === undefined ? 30000 : o.connectionTimeout;
            this.timer = timeout > 0 ? setTimeout(() => this.fail(clientError('Connection timeout after ' + timeout / 1000 + 's',
                'ERR_POSTGRES_CONNECTION_TIMEOUT')), timeout) : null;
            sock.once('connect', () => {
                if (!o.tls) {
                    sock._direct((buffer, size) => this.data(buffer, size), true);
                    this.startup();
                    return;
                }
                // SSLRequest: 'S' and the TLS handshake on the same socket, or 'N' (refused).
                sock.write(Buffer.concat([int32(8), int32(80877103)]));
                sock.once('data', (b) => {
                    if (b[0] !== 0x53) return this.fail(clientError('The server does not support SSL connections', 'ERR_POSTGRES_TLS_NOT_AVAILABLE'));
                    const secure = require('node/tls').connect({ socket: sock, servername: o.hostname, ...o.tls });
                    this.sock = secure;
                    let rest = null;
                    secure.on('data', (chunk) => {
                        const b = rest === null ? chunk : Buffer.concat([rest, chunk]);
                        const used = this.data(b, b.length);
                        rest = used < b.length ? Buffer.from(b.subarray(used)) : null;
                    });
                    secure.on('error', (e) => this.fail(clientError(e.message, 'ERR_POSTGRES_CONNECTION_CLOSED')));
                    secure.once('secureConnect', () => this.startup());
                });
            });
            // As Bun: a connection that cannot be made (refused, no such host) has one message and code.
            sock.on('error', (e) => this.fail(this.startFail && !sock.remoteAddress ? clientError('Failed to connect', 'ERR_POSTGRES_CONNECTION_REFUSED')
                : clientError(e.message || 'Connection failed', 'ERR_POSTGRES_CONNECTION_CLOSED')));
            sock.on('close', () => this.fail(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED')));
        });
        return this.ready;
    }
    startup() {
        const o = this.options;
        const body = Buffer.concat([int32(196608), cstr('user'), cstr(o.username), cstr('database'), cstr(o.database),
            cstr('client_encoding'), cstr('UTF8'), Buffer.from(o.query), Buffer.from([0])]);
        this.sock.write(Buffer.concat([int32(body.length + 4), body]));
    }
    fail(error) {
        if (this.closed) return;
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        if (this.startFail) {
            const f = this.startFail;
            this.startFail = null;
            f(error);
            this.unsent(error);
        }
        for (const q of this.takeQueue()) q._reject(error);
        if (this.sock) this.sock.destroy();
        if (this.onClose) this.onClose(this, error);
    }
    /// Cancels a query of this connection, as Bun: one not sent yet fails and is not sent; for the one that runs, the
    /// server is asked to cancel it (and it fails with the server's error); one behind another is left. False: not here.
    cancel(query) {
        const queue = this.queue, pending = this.pending;
        const at = this.parked === null ? -1 : this.parked.indexOf(query);
        if (at >= 0) {
            if (at === 0) this.parked[0] = kDropped;  // the statement it asked for is still described
            else this.parked.splice(at, 1);
            query._reject(clientError('Query cancelled', 'ERR_POSTGRES_QUERY_CANCELLED'));
            return true;
        }
        const i = queue.indexOf(query, this.head);
        if (i < 0) return false;
        const k = pending.length - (queue.length - i) / 4 * 5;  // its place in what this turn sends
        if (k >= 0) {
            // A query that makes a statement leaves the statement to the ones after it.
            if (pending[k] === 1) {
                pending[k] = 4;
                queue[i] = kDropped;
            } else {
                pending.splice(k, 5);
                queue.splice(i, 4);
            }
            query._reject(clientError('Query cancelled', 'ERR_POSTGRES_QUERY_CANCELLED'));
        } else if (i === this.head && this.pid !== undefined) {
            const o = this.options;
            const sock = require('node/net').connect({ host: o.hostname, port: o.port });
            sock.on('error', () => {});
            sock.once('connect', () => sock.end(Buffer.concat([int32(16), int32(80877102), int32(this.pid), int32(this.secret)])));
        }
        return true;
    }
    /// The queries of the queue, which is empty after.
    takeQueue() {
        const waiting = [];
        for (let i = this.head; i < this.queue.length; i += 4)
            if (this.queue[i] !== kPrepare && this.queue[i] !== kDropped) waiting.push(this.queue[i]);
        if (this.parked !== null) for (const q of this.parked) if (q !== kDropped) waiting.push(q);
        this.parked = null;
        this.queue = [];
        this.head = 0;
        this.pending = [];
        return waiting;
    }
    /// The start failed: the queries put on this connection were not sent, and another connection takes them.
    unsent(error) {
        const waiting = this.takeQueue();
        if (this.onUnsent) this.onUnsent(this, waiting, error);
        else for (const q of waiting) q._reject(error);
    }
    close() {
        if (this.closed) return;
        if (this.startDone) this.unsent(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        this.flush();
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        if (this.sock && !this.sock.destroyed) this.sock.end(frame('X', Buffer.alloc(0)));
        if (this.onClose) this.onClose(this);
    }
    /// The messages in the first `size` bytes of b, which is overwritten after: how many bytes the whole ones are.
    data(b, size) {
        let at = 0;
        for (;;) {
            // Results in C++ (proto.pgParse): their rows made and their queries settled there; it stops at a message
            // that is read here. A query whose values the JavaScript makes, or that failed, is finished here.
            const queue = this.queue, h = this.head;
            if (h < queue.length && this.startDone === null) {
                const st = queue[h + 1];
                const d = st !== null ? st : this.cur;  // who knows the columns
                const mode = lateMode ? (queue[h + 3] = (queue[h][kS].flags >> kModeShift)) : queue[h + 3];
                const known = mode !== 2 && d !== null && d.keys !== null;
                const settle = st === null || !known || this.error !== null || st.jsCols.length !== 0 ? 0 : lateMode ? 1 : 2;
                const r = proto.pgParse(b, at, queue, h, known ? d.keys : null, known ? d.oids : null, known ? d.like : null, mode, settle,
                    known ? d.proto : null, size);
                at = r[0];
                if (r[2] !== h) this.advance(r[2]);
                if (r[3] !== undefined) {
                    this.command = r[3];
                    this.count = r[4];
                    if (st === null) this.result();
                }
                if (r[1] === 1) { this.finish(); continue; }
                if (r[1] === 0) break;
                if (r[1] === 3) continue;
            }
            if (size - at < 5) break;
            const len = b.readInt32BE(at + 1);
            if (size - at < len + 1) break;
            this.message(b[at], b, at + 5, at + 1 + len);
            at += len + 1;
        }
        return at;
    }
    /// The queries before 'head' are settled.
    advance(head) {
        const queue = this.queue;
        if (head === queue.length) {
            queue.length = 0;
            this.head = 0;
        } else if (head > 16384 && head * 2 > queue.length) {
            this.queue = queue.slice(head);
            this.head = 0;
        } else {
            queue.fill(undefined, this.head, head);
            this.head = head;
        }
    }
    /// The query at the head has its result (ReadyForQuery).
    finish() {
        const queue = this.queue, h = this.head;
        const query = queue[h], st = queue[h + 1], rows = queue[h + 2] || [], mode = queue[h + 3];
        const error = this.error, command = this.command, count = this.count, results = this.results;
        this.error = null;
        this.fields = null;
        this.cur = null;
        this.results = null;
        this.command = '';
        this.count = 0;
        this.advance(h + 4);
        // A statement that failed to prepare is not used again.
        if (error && st !== null && st.keys === null && this.statements.get(st.key) === st) this.statements.delete(st.key);
        if (query === kPrepare) {
            // The queries that waited for the statement go on, in their order. The first one asked for it.
            const parked = this.parked;
            this.parked = null;
            if (error) parked[0]._reject(error);
            else if (parked[0] !== kDropped) this.run(parked[0], parked[0][kS], st);
            for (let i = 1; i < parked.length; i++) this.run(parked[i], parked[i][kS]);
            return;
        }
        if (error) return query._reject(error);
        // A simple query: the one result of its statement, or a list of the results of its statements.
        if (results !== null) return query._resolve(results.length === 1 ? results[0] : results);
        if (st !== null) decodeRows(st, rows, mode);
        query._resolve(finishRows(rows, command, count, st !== null && st.proto !== null ? st.proto : resultPrototype({ string: query[kS].text, types: [], columns: [] })));
    }
    /// A result of a simple query is complete (CommandComplete).
    result() {
        const queue = this.queue, h = this.head;
        const rows = queue[h + 2] || [];
        queue[h + 2] = undefined;
        if (this.cur !== null) decodeRows(this.cur, rows, queue[h + 3]);
        if (this.results === null) this.results = [];
        this.results.push(finishRows(rows, this.command, this.count,
            this.cur !== null ? this.cur.proto : resultPrototype({ string: queue[h][kS].text, types: [], columns: [] })));
        this.fields = null;
        this.cur = null;
        this.command = '';
        this.count = 0;
    }
    /// One message: its type and its body, b[s..e) (no view made of it).
    message(type, b, s, e) {
        switch (type) {
            case 0x52: return this.auth(b.subarray(s, e));                       // R authentication
            case 0x4b:                                               // K key data, for a cancel request
                this.pid = b.readInt32BE(s);
                this.secret = b.readInt32BE(s + 4);
                return;
            case 0x41: {                                             // A notification
                const end = b.indexOf(0, s + 4);
                if (this.onNotify) this.onNotify(b.toString('utf8', s + 4, end), b.toString('utf8', end + 1, e - 1));
                return;
            }
            case 0x53: case 0x4e: return;                            // S parameter, N notice
            case 0x5a: {                                             // Z ready for query
                if (this.startDone) {
                    if (this.timer) clearTimeout(this.timer);
                    const done = this.startDone;
                    this.startDone = null;
                    this.startFail = null;
                    done();
                    this.flush();  // the queries put on this connection while it started
                    return;
                }
                if (this.head < this.queue.length) this.finish();
                return;
            }
            case 0x45: {                                             // E error
                const fields = [];
                let i = s;
                while (i < e && b[i] !== 0) {
                    const end = b.indexOf(0, i + 1);
                    fields.push([String.fromCharCode(b[i]), b.toString('utf8', i + 1, end)]);
                    i = end + 1;
                }
                const err = serverError(fields);
                if (this.startFail) {
                    const f = this.startFail;
                    this.startFail = null;
                    this.startDone = null;
                    f(err);
                    this.unsent(err);
                    this.close();
                    return;
                }
                if (this.head < this.queue.length) this.error = err;
                return;
            }
        }
        const queue = this.queue, h = this.head;
        if (h >= queue.length) return;
        const st = queue[h + 1];
        switch (type) {
            case 0x54: {                                             // T row description
                const n = b.readInt16BE(s);
                let i = s + 2;
                const fields = new Array(n);
                for (let k = 0; k < n; k++) {
                    const end = b.indexOf(0, i);
                    const name = b.toString('utf8', i, end);
                    i = end + 1;
                    fields[k] = [name, b.readInt32BE(i + 6), b.readInt32BE(i), b.readInt16BE(i + 4)];
                    i += 18;
                }
                if (this.options.bigint) for (const f of fields) if (f[1] === 20 || f[1] === 1016) f[1] = -f[1];
                if (st !== null) describe(st, fields, this.options.transform);
                else {
                    this.fields = fields;
                    this.cur = describe({ np: 0, text: queue[h][kS].text, types: [] }, fields, this.options.transform);
                }
                return;
            }
            case 0x74: {                                             // t parameter description
                // As Bun: a value for a json parameter goes as JSON, a string too.
                const n = b.readInt16BE(s);
                st.types = new Array(n);
                for (let k = 0; k < n; k++) {
                    const oid = st.types[k] = b.readInt32BE(s + 2 + 4 * k);
                    if (oid === 114 || oid === 3802) (st.json || (st.json = [])).push(k);
                }
                return;
            }
            case 0x6e:                                               // n no data
                if (st !== null) describe(st, []);
                return;
            case 0x44: {                                             // D data row
                const n = b.readInt16BE(s);
                let i = s + 2;
                const mode = queue[h + 3];
                const fields = st !== null && st.fields !== null ? st.fields : this.fields || [];
                const row = mode === 0 ? {} : new Array(n);
                for (let k = 0; k < n; k++) {
                    const len = b.readInt32BE(i);
                    i += 4;
                    let v = null;
                    if (len >= 0) {
                        v = mode === 2 ? Buffer.from(b.subarray(i, i + len))
                            : decodeValue(fields[k][1], b.toString('utf8', i, i + len));
                        i += len;
                    }
                    if (mode === 0) row[fields[k][0]] = v;
                    else row[k] = v;
                }
                if (queue[h + 2] === undefined) queue[h + 2] = [];
                queue[h + 2].push(row);
                return;
            }
            case 0x43: {                                             // C command complete
                const parts = b.toString('utf8', s, e - 1).split(' ');
                this.command = parts[0] === 'CREATE' || parts[0] === 'DROP' || parts[0] === 'ALTER' ? parts.slice(0, 2).join(' ') : parts[0];
                const last = Number(parts[parts.length - 1]);
                this.count = Number.isNaN(last) ? 0 : last;
                if (st === null) this.result();
                return;
            }
        }
    }
    auth(body) {
        const kind = body.readInt32BE(0);
        const o = this.options;
        const crypto = require('node/crypto');
        if (kind === 0) return;
        if (kind === 3) return this.sock.write(frame('p', cstr(o.password)));
        if (kind === 5) {
            const salt = body.subarray(4, 8);
            const inner = crypto.createHash('md5').update(o.password + o.username).digest('hex');
            const outer = crypto.createHash('md5').update(Buffer.concat([Buffer.from(inner), salt])).digest('hex');
            return this.sock.write(frame('p', cstr('md5' + outer)));
        }
        if (kind === 10) {  // SASL: SCRAM-SHA-256
            this.nonce = crypto.randomBytes(18).toString('base64');
            this.firstBare = 'n=*,r=' + this.nonce;
            const first = Buffer.from('n,,' + this.firstBare);
            return this.sock.write(frame('p', Buffer.concat([cstr('SCRAM-SHA-256'), int32(first.length), first])));
        }
        if (kind === 11) {
            const server = body.toString('utf8', 4);
            const attrs = Object.fromEntries(server.split(',').map((p) => [p[0], p.slice(2)]));
            if (!attrs.r.startsWith(this.nonce)) return this.fail(clientError('SCRAM: the server nonce is wrong', 'ERR_POSTGRES_SASL_SIGNATURE_MISMATCH'));
            const salted = crypto.pbkdf2Sync(o.password, Buffer.from(attrs.s, 'base64'), Number(attrs.i), 32, 'sha256');
            const clientKey = crypto.createHmac('sha256', salted).update('Client Key').digest();
            const storedKey = crypto.createHash('sha256').update(clientKey).digest();
            const finalBare = 'c=biws,r=' + attrs.r;
            const message = this.firstBare + ',' + server + ',' + finalBare;
            const signature = crypto.createHmac('sha256', storedKey).update(message).digest();
            const proof = Buffer.alloc(32);
            for (let i = 0; i < 32; i++) proof[i] = clientKey[i] ^ signature[i];
            const serverKey = crypto.createHmac('sha256', salted).update('Server Key').digest();
            this.serverSignature = crypto.createHmac('sha256', serverKey).update(message).digest('base64');
            return this.sock.write(frame('p', Buffer.from(finalBare + ',p=' + proof.toString('base64'))));
        }
        if (kind === 12) {
            const v = body.toString('utf8', 4).split(',').find((p) => p.startsWith('v='));
            if (!v || v.slice(2) !== this.serverSignature)
                this.fail(clientError('SCRAM: the server signature is wrong', 'ERR_POSTGRES_SASL_SIGNATURE_MISMATCH'));
            return;
        }
        this.fail(clientError('Unsupported authentication method ' + kind, 'ERR_POSTGRES_UNSUPPORTED_AUTHENTICATION_METHOD'));
    }
    /// Sends a built query (with the others of this turn, in one write); it is settled when the server is ready again.
    run(query, s, described) {
        if (this.closed) return query._reject(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        if (this.parked !== null) {
            this.parked.push(query);
            return;
        }
        const text = s.text, params = s.params;
        const mode = s.flags >> kModeShift;
        if (s.flags & kSimple) {
            this.queue.push(query, null, undefined, mode);
            this.pending.push(3, null, text, null, null);
            this.schedule();
            return;
        }
        // Strings, finite numbers, booleans and null go to C++ as they are; anything else is text first, here. Each
        // parameter has a class, which gives the type the statement declares for it (as Bun: a number is int4, int8
        // or float8, a boolean bool, a bigint int8 or numeric, bytes bytea; the server infers the rest). The classes
        // of up to 16 parameters are the digits of one number, 'sig'; of more, of a string.
        let p = params, sig = 0, long = '';
        const n = p.length;
        for (let i = 0; i < n; i++) {
            const v = p[i];
            let c = 0;
            if (typeof v === 'number') {
                c = (v | 0) === v && (v !== 0 || 1 / v > 0) ? 1 : Number.isSafeInteger(v) && v !== 0 ? 2 : 3;
                if (v - v !== 0) {
                    if (p === params) p = params.slice();
                    p[i] = String(v);
                }
            } else if (typeof v === 'boolean') {
                c = 4;
            } else if (v === null || v === undefined) {
                c = 7;
            } else if (typeof v !== 'string') {
                if (p === params) p = params.slice();
                if (typeof v === 'bigint') c = v >= -9223372036854775808n && v <= 9223372036854775807n ? 2 : 6;
                else if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) c = 5;
                p[i] = param(v);
            }
            if (n > 16) long += c;
            else sig = sig * 8 + c;
        }
        if (n > 16) sig = long;
        // The text is the key of the first statement of a text (no string is made); the same text with other
        // classes or another number of parameters gets a key of its own.
        let key = text;
        let st = described;
        if (st === undefined) {
            st = this.options.prepare ? this.statements.get(key) : undefined;
            if (st !== undefined && (st.sig !== sig || st.np !== n)) {
                key = text + '\0' + n + '\0' + sig;
                st = this.statements.get(key);
            }
        }
        if (st === undefined && !this.options.prepare) {
            // No statement is kept: each query is parsed, bound and run with the unnamed one.
            st = { name: '', key, text, np: n, sig, types: typesOf(sig, n) || new Array(n).fill(0), fields: null, keys: null, oids: null, jsCols: null, like: null, json: null, proto: null };
            this.pending.push(1, '', text, p, st.types);
            this.queue.push(query, st, undefined, mode);
        } else if (st !== undefined) {
            if (st.json !== null) {
                if (p === params) p = params.slice();
                for (const i of st.json)
                    if (params[i] !== null && params[i] !== undefined && !(params[i] instanceof SQLArray)) p[i] = JSON.stringify(params[i]);
            }
            // Bind names as many parameters as the statement has, as Bun: with too few values the server says
            // "insufficient data left in message".
            this.pending.push(2, st.name, null, p, st.types.length);
            this.queue.push(query, st, undefined, mode);
        } else {
            // Named (and kept) while the connection has fewer than 256; unnamed after.
            const name = this.statements.size < 256 ? 'p' + ++this.nextStatement : '';
            st = { name, key, text, np: n, sig, types: null, fields: null, keys: null, oids: null, jsCols: null, like: null, json: null, proto: null };
            if (name) this.statements.set(key, st);
            // The statement is described first (the types of its parameters, its columns); this query and the ones
            // after it wait. A json parameter is written another way, and a result knows its statement.
            this.parked = [query];
            this.pending.push(4, name, text, p, typesOf(sig, n));
            this.queue.push(kPrepare, st, undefined, 0);
        }
        this.schedule();
    }
    schedule() {
        if (!this.flushQueued) {
            this.flushQueued = true;
            queueMicrotask(this.flushFn);
        }
    }
    flush() {
        this.flushQueued = false;
        const list = this.pending, sock = this.sock;
        if (list.length === 0 || this.closed || !sock || this.startDone) return;
        // A plain socket: encoded into the write in C++, with no byte array.
        if (!this.options.tls && sock._id !== null && sock.writableLength === 0 && !sock.destroyed) sock._bytesWritten += native.net.pgWrite(sock._id, list, sock._directDone);
        else {
            const bytes = proto.pgEncode(list);
            sock.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
        }
        list.length = 0;
    }
}

/// The type of each parameter for Parse, from the classes in 'sig'; null when the server infers them all.
const kClassTypes = [0, 23, 20, 701, 16, 17, 1700, 0];
function typesOf(sig, n) {
    if (sig === 0) return null;
    const types = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
        if (n > 16) types[i] = kClassTypes[sig.charCodeAt(i) - 48];
        else {
            types[i] = kClassTypes[sig % 8];
            sig = Math.floor(sig / 8);
        }
    }
    return types;
}

/// A statement's columns as C++ reads its rows: the names, and the types it decodes (0: text, which the JavaScript
/// decodes afterwards for jsCols, or passes on).
const kNativeTypes = new Set([16, 17, 21, 23, 26, 700, 701, 114, 3802, -20]);
const kJsTypes = new Set([1082, 1114, 1184]);  // date, timestamp, timestamptz (and the arrays)
function describe(st, fields, transform) {
    st.proto = resultPrototype({ string: st.text, types: st.types || [], columns: fields.map((f) => ({ name: f[0], type: Math.abs(f[1]), table: f[2], number: f[3] })) });
    st.fields = fields;
    st.keys = fields.map((f) => f[0]);
    if (transform) {
        const from = typeof transform.column === 'function' ? transform.column : transform.column && transform.column.from;
        if (from) st.keys = st.keys.map((k) => from(k));
    }
    st.like = proto.pgLike(st.keys);
    st.oids = fields.map((f) => (kNativeTypes.has(f[1]) ? f[1] : 0));
    st.jsCols = [];
    fields.forEach((f, k) => { if (kJsTypes.has(f[1]) || kArrayOf[f[1]] !== undefined) st.jsCols.push(k); });
    return st;
}

// ---- queries ----
/// Whether a text begins a transaction. The first letters are looked at before the pattern, which few texts need.
function beginsTransaction(text) {
    const c0 = text.charCodeAt(0) | 32, c1 = text.charCodeAt(1) | 32;
    return (c0 === 32 || (c0 === 98 && c1 === 101) || (c0 === 115 && c1 === 116)) && /^\s*(begin|start\s+transaction)\b/i.test(text);
}
class Query extends Promise {
    static get [Symbol.species]() { return Promise; }
    _start() {
        const s = this[kS];
        const flags = s.flags;
        if (flags & kStarted) return;
        s.flags = flags | kStarted;
        if (flags & kFragment) return;
        if (s.target === null) {
            // sql(value) with no template: only a part of a query.
            return this._reject(typeof s.values === 'string' ? clientError('Query not called as a tagged template literal', 'ERR_POSTGRES_NOT_TAGGED_CALL')
                : new SyntaxError('Invalid query: SQL Fragment cannot be executed or was misused'));
        }
        if (flags & kCancelled) {
            s.flags |= kUnsent;
            return this._reject(clientError('Query cancelled', 'ERR_POSTGRES_QUERY_CANCELLED'));
        }
        let check = false;
        try {
            if (s.text === undefined) {
                const strings = s.strings, values = s.values;
                if (allParams(values)) {
                    let text = kTexts.get(strings);
                    if (text === undefined) {
                        text = build(strings, values, []);
                        // A text that may not run on a pool is not kept: it is looked at each time, below.
                        if (beginsTransaction(text)) check = true;
                        else kTexts.set(strings, text);
                    }
                    s.text = text;
                    s.params = values;
                } else {
                    const params = [];
                    s.text = build(strings, values, params);
                    s.params = params;
                    check = true;
                }
            } else {
                check = true;
            }
        } catch (e) {
            this._reject(e);
            return;
        }
        if (flags & kSimple && s.params.length !== 0) {
            this._reject(invalidArgument('simple query cannot have parameters', 'ERR_INVALID_ARG_TYPE'));
            return;
        }
        // As Bun: BEGIN on a pool would open a transaction on one connection of many; only sql.begin, a reserved
        // connection or a pool of one may.
        if (check && s.target.pooled && beginsTransaction(s.text))
            return this._reject(clientError('Only use sql.begin, sql.reserved or max: 1', 'ERR_POSTGRES_UNSAFE_TRANSACTION'));
        s.target(this, s);
    }
    _resolve(v) { settle(this, v); }
    _reject(e) { fail(this, e); }
    then(onFulfilled, onRejected) {
        this._start();
        return super.then(onFulfilled, onRejected);
    }
    execute() { this._start(); return this; }
    values() { return this._mode(1); }
    raw() { return this._mode(2); }
    _mode(mode) {
        const s = this[kS];
        s.flags = (s.flags & 31) | (mode << kModeShift);
        if (s.flags & kStarted) lateMode = true;
        return this;
    }
    simple() { this[kS].flags |= kSimple; return this; }
    cancel() {
        const s = this[kS];
        if (s.flags & kCancelled) return this;
        s.flags |= kCancelled;
        if (s.flags & kStarted && s.target !== null && s.target.cancel) s.target.cancel(this);
        return this;
    }
    get active() { return (this[kS].flags & kStarted) !== 0 && native.promiseState(this)[0] === 0; }
    get cancelled() { return (this[kS].flags & kCancelled) !== 0; }
    // As Bun shows a query: its class and what it has done.
    [Symbol.for('nodejs.util.inspect.custom')]() {
        const s = this[kS];
        const state = native.promiseState(this)[0];
        const executed = (s.flags & (kStarted | kUnsent)) === kStarted && s.target !== null;
        return 'Query { ' + [executed && state === 0 && 'active', s.flags & kCancelled && 'cancelled', executed && 'executed', state === 2 && 'error'].filter(Boolean).join(' ') + ' }';
    }
}
const kQueryPrototype = Query.prototype;
// A query got its mode after it was sent: from then on each result reads its query's mode, and C++ settles one at a time.
let lateMode = false;
/// A query of a template (strings and values), or of a text and its parameters (strings null). It is a promise the
/// runtime makes, with no resolving functions: nothing holds the query but its user and the connection.
function makeQuery(target, strings, values, unsafeText, unsafeParams) {
    const q = newPromise(kQueryPrototype);
    if (unsafeText === undefined) {
        q[kS] = { target, strings, values, text: undefined, params: undefined, flags: 0 };
    } else {
        // As Bun: a text with no parameters is a simple query (it may hold many statements).
        const params = unsafeParams || [];
        q[kS] = { target, strings: null, values: null, text: unsafeText, params, flags: params.length === 0 ? kSimple : 0 };
    }
    return q;
}

// ---- options ----
const kSslModes = { disable: 0, prefer: 1, require: 2, 'verify-ca': 3, 'verify-full': 4 };
/// The options as Bun's SQL shows them (sql.options): its names, order and defaults; times in milliseconds.
function parseOptions(url, options) {
    if (url && typeof url === 'object' && !(url instanceof URL)) { options = url; url = undefined; }
    options = options || {};
    const env = process.env;
    url = url || options.url || env.POSTGRES_URL || env.DATABASE_URL || env.PGURL || env.PG_URL;
    const adapter = options.adapter === undefined ? 'postgres' : options.adapter;
    if (!['postgres', 'sqlite', 'mysql', 'mariadb'].includes(adapter))
        throw new Error('Unsupported adapter: ' + adapter + '. Supported adapters: "postgres", "sqlite", "mysql", "mariadb"');
    let tls = options.tls || options.ssl || undefined, sslMode = tls ? 2 : 0, query = '';
    // What the program gives goes before the URL, and the URL before the environment.
    const from = {};
    if (url) {
        const u = new URL(String(url));
        if (u.hostname) from.hostname = decodeURIComponent(u.hostname);
        if (u.port) from.port = u.port;
        if (u.username) from.username = decodeURIComponent(u.username);
        if (u.password) from.password = decodeURIComponent(u.password);
        if (u.pathname.length > 1) from.database = decodeURIComponent(u.pathname.slice(1));
        for (const [k, v] of u.searchParams) {
            if (k !== 'sslmode') query += k + '\0' + v + '\0';  // parameters of the start of a connection
            else if (kSslModes[v]) { sslMode = kSslModes[v]; tls = tls || true; }
        }
    }
    const o = {
        adapter,
        hostname: options.hostname || options.host || from.hostname || env.PGHOST || 'localhost',
        port: Number(options.port || from.port || env.PGPORT || 5432),
        username: options.username || options.user || from.username || env.PGUSER || env.USER || 'postgres',
        password: options.password || options.pass || from.password || env.PGPASSWORD || '',
        database: options.database || options.db || from.database || env.PGDATABASE || '',
    };
    if (!o.database) o.database = o.username;
    // tls: undefined, or the options of the TLS connection with the server's name.
    o.tls = tls ? Object.assign(Object.create(null), { serverName: o.hostname },
        tls instanceof Blob ? { ca: tls } : typeof tls === 'object' ? tls : null) : undefined;  // (a file: the authorities)
    o.prepare = options.prepare !== false;
    o.allowPublicKeyRetrieval = false;
    o.foundRows = false;
    o.channelBinding = 'disable';
    o.bigint = options.bigint;
    o.sslMode = sslMode;
    o.query = query;
    const invalid = (name, range, v) => invalidArgument("The property 'options." + name + "' must be a non-negative integer " + range + '. Received ' + Bun.inspect(v),
        'ERR_INVALID_ARG_VALUE');
    o.max = options.max === undefined || options.max === null ? 10 : Number(options.max);
    if (!(o.max >= 1 && o.max <= 2 ** 31) || o.max % 1 !== 0) throw invalid('max', 'between 1 and 2^31', o.max);
    // Seconds from the program, milliseconds here; a member only when the program gave one.
    for (const [name, other] of [['idleTimeout', 'idle_timeout'], ['connectionTimeout', 'connection_timeout'], ['maxLifetime', 'max_lifetime']]) {
        const v = options[name] ?? options[other];
        if (v === undefined || v === null) continue;
        const n = Number(v);
        if (!(n >= 0 && n < 2 ** 31)) throw invalid(other, 'less than 2^31', n);
        o[name] = n * 1000;
    }
    if (typeof options.onconnect === 'function') o.onconnect = options.onconnect;
    if (typeof options.onclose === 'function') o.onclose = options.onclose;
    if (options.transform) o.transform = options.transform;
    return o;
}

// As Bun's SQL.camel, SQL.pascal and SQL.kebab: the names of a result's columns from the database's snake_case.
function toPascal(x) {
    let out = x[0].toUpperCase();
    for (let i = 1; i < x.length; i++) out += x[i] === '_' ? x[++i].toUpperCase() : x[i];
    return out;
}
function toCamel(x) {
    let out = x[0];
    for (let i = 1; i < x.length; i++) out += x[i] === '_' ? x[++i].toUpperCase() : x[i];
    return out;
}
const toKebab = (x) => x.replace(/_/g, '-');
const fromCamel = (x) => x.replace(/([A-Z])/g, '_$1').toLowerCase();
const fromPascal = (x) => (x.slice(0, 1) + x.slice(1).replace(/([A-Z])/g, '_$1')).toLowerCase();
const fromKebab = (x) => x.replace(/-/g, '_');

// ---- the pool and the sql function ----
class Pool {
    constructor(options) {
        this.options = options;
        this.all = [];
        this.idle = [];
        this.waiting = [];      // who waits for a connection
        this.best = null;       // the connection that takes the next queries of this turn's burst, bestLeft more
        this.bestLeft = 0;
        this.picks = 0;         // the picks of this turn
        this.endTurn = () => { this.best = null; this.picks = 0; };
        this.closed = false;
    }
    /// Gives use(connection) a connection, or use(null, error).
    acquire(use) {
        if (this.closed) return use(null, clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        while (this.idle.length) {
            const c = this.idle.pop();
            if (c.closed) continue;
            // A connection past its lifetime is closed when it has no query, and another one opens.
            if (this.options.maxLifetime > 0 && Date.now() - c.born > this.options.maxLifetime && c.queue.length === c.head && c.parked === null) {
                c.close();
                continue;
            }
            return use(c);
        }
        if (this.all.length < this.options.max) {
            const conn = this.connect();
            conn.ready.then(() => use(conn), (e) => use(null, e));
            return;
        }
        this.waiting.push(use);
    }
    /// A new connection of the pool, which starts.
    connect() {
        const conn = new Connection(this.options);
        this.all.push(conn);
        // Queries of a connection that did not start go to the others; with no other they fail as it did.
        conn.onUnsent = (x, queries, error) => {
            for (const q of queries) {
                const c = this.pick(x);
                if (c !== null) c.run(q, q[kS]);
                else q._reject(error);
            }
        };
        const o = this.options;
        conn.born = Date.now();
        conn.onClose = (x, error) => {
            this.drop(x);
            const i = this.idle.indexOf(x);
            if (i >= 0) this.idle.splice(i, 1);
            if (x.idleTimer) clearTimeout(x.idleTimer);
            if (o.onclose) o.onclose(error || clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        };
        conn.open().then(() => { if (o.onconnect) o.onconnect(null); }, (e) => {
            this.drop(conn);
            if (o.onconnect) o.onconnect(e);
        });
        return conn;
    }
    drop(c) {
        const i = this.all.indexOf(c);
        if (i >= 0) this.all.splice(i, 1);
    }
    release(c) {
        if (c.closed) return;
        const next = this.waiting.shift();
        if (next) return next(c);
        this.idle.push(c);
        if (this.options.idleTimeout > 0) this.idleAfter(c);
    }
    /// Closes an idle connection that has had no query for idleTimeout.
    idleAfter(c) {
        if (c.idleTimer) clearTimeout(c.idleTimer);
        c.idleTimer = setTimeout(() => {
            c.idleTimer = null;
            if (c.closed || c.held) return;
            if (c.queue.length === c.head && c.parked === null && this.idle.includes(c)) c.close();
            else if (this.idle.includes(c)) this.idleAfter(c);
        }, this.options.idleTimeout);
        if (c.idleTimer.unref) c.idleTimer.unref();
    }
    /// The least busy connection that no transaction or reservation holds, 'not' left out. One that still starts
    /// counts: it sends its queries when it has started.
    pick(not) {
        const all = this.all;
        let best = null, least = 0;
        for (let i = 0; i < all.length; i++) {
            const c = all[i];
            if (c === not || c.held || c.closed || !c.ready) continue;
            // Its queries not answered yet, and those that wait for a statement.
            const load = c.queue.length - c.head + (c.parked === null ? 0 : c.parked.length * 4);
            if (best === null || load < least) {
                best = c;
                least = load;
            }
        }
        return best;
    }
    /// One query on any connection. When every connection is in use and no more may be opened, it goes behind the
    /// queries already put on the least busy one (pipelining: the server answers in order).
    run(query, s) {
        if (!this.closed && this.idle.length === 0 && this.all.length >= this.options.max) {
            // A pick serves more queries as the burst of this turn grows (16 at most): the connections are not
            // compared for each query of a large burst, and a few queries still go one to a connection.
            let best = this.best;
            if (best === null || --this.bestLeft < 0 || best.closed || best.held) {
                best = this.best = this.pick(null);
                this.bestLeft = Math.min(this.picks++ >> 3, 15);
                if (this.picks === 1) queueMicrotask(this.endTurn);
            }
            if (best !== null) {
                best.run(query, s);
                return;
            }
        }
        if (!this.closed && this.idle.length === 0 && this.all.length < this.options.max) {
            // A new connection takes the query at once and sends it when it has started: the queries of a turn keep
            // their order on it.
            const c = this.connect();
            const done = () => this.release(c);
            query.then(done, done);
            c.run(query, s);
            return;
        }
        this.acquire((c, err) => {
            if (!c) return query._reject(err);
            const done = () => this.release(c);
            query.then(done, done);
            c.run(query, s);
        });
    }
    cancel(query) {
        for (const c of this.all) if (c.cancel(query)) return;
    }
    close() {
        this.closed = true;
        for (const w of this.waiting.splice(0)) w(null, clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        for (const c of [...this.all]) c.close();
        this.idle = [];
    }
}

/// A sql function whose queries go to run(query): the pool's, or one held connection's.
function makeSql(run, pool, extra) {
    function sql(strings, ...values) {
        if (Array.isArray(strings) && Array.isArray(strings.raw)) return makeQuery(run, strings, values);
        if (typeof strings === 'object') {
            const rows = Array.isArray(strings) ? strings : [strings];
            return new SQLHelper(rows, values.length !== 0 ? values : typeof rows[0] === 'object' && rows[0] !== null && !(rows[0] instanceof Date) ? Object.keys(rows[0]) : []);
        }
        const q = newPromise(kQueryPrototype);
        q[kS] = { target: null, strings: null, values: strings, text: undefined, params: undefined, flags: 0 };
        return q;
    }
    sql.unsafe = (text, params) => makeQuery(run, null, null, String(text), params);
    sql.array = (values, type) => new SQLArray(values, type);
    sql.json = (value) => new SQLJSONParameter(value);
    sql.file = async (path, params) => makeQuery(run, null, null, await require('node/fs').promises.readFile(path, 'utf8'), params);
    sql.options = pool.options;
    sql.flush = () => {};
    Object.assign(sql, pool.common, extra);
    if (sql.connect === undefined) sql.connect = async () => sql;  // a held connection is connected
    return sql;
}

/// The runner of a connection held for a transaction or a reservation: its queries go one after another.
function held(conn) {
    let chain = Promise.resolve();
    const run = (query) => {
        const prev = chain;
        chain = new Promise((done) => {
            prev.then(() => {
                const fin = () => done();
                query.then(fin, fin);
                conn.run(query, query[kS]);
            });
        });
    };
    run.cancel = (query) => conn.cancel(query);
    return run;
}

/// The arguments of begin: (fn) or (options, fn). Bun's errors for others.
const bad = (name, kind, v) => invalidArgument("The argument '" + name + "' must be a " + kind + '. Received ' + Bun.inspect(v), 'ERR_INVALID_ARG_VALUE');
function beginArguments(opts, fn) {
    if (typeof opts === 'function') return ['', opts];
    if (typeof opts !== 'string') throw bad('options', 'string', opts);
    if (typeof fn !== 'function') throw bad('fn', 'function', fn);
    return [opts, fn];
}

/// A transaction on a held connection: fn(tx), then COMMIT, or ROLLBACK when it throws.
async function transact(conn, pool, opts, fn, prepared) {
    const inner = held(conn);
    let n = 0, lost, over = false;
    // A query of the transaction awaited after its end would run on a connection that others have.
    const run = (q) => (over ? q._reject(clientError('cannot run a query after its transaction or savepoint ended', 'ERR_POSTGRES_INVALID_TRANSACTION_STATE')) : inner(q));
    run.cancel = inner.cancel;
    const tx = makeSql(run, pool, {});
    tx.savepoint = async (name, body) => {
        if (typeof name === 'function') { body = name; name = ''; }
        const id = 's' + ++n + (name ? '_' + name : '');
        await tx.unsafe('SAVEPOINT ' + id);
        try {
            let r = await body(tx);
            if (Array.isArray(r)) r = await Promise.all(r);
            await tx.unsafe('RELEASE SAVEPOINT ' + id);
            return r;
        } catch (e) {
            await tx.unsafe('ROLLBACK TO SAVEPOINT ' + id);
            throw e;
        }
    };
    tx.begin = tx.transaction = async () => {
        throw clientError('cannot call begin inside a transaction use savepoint() instead', 'ERR_POSTGRES_INVALID_TRANSACTION_STATE');
    };
    tx.close = tx.end = async () => conn.close();  // as Bun: the transaction's connection closes, and COMMIT fails
    try {
        await tx.unsafe('BEGIN' + (opts ? ' ' + opts : ''));
        let r = await fn(tx);
        if (Array.isArray(r)) r = await Promise.all(r);
        // A distributed transaction is prepared under its name, for commitDistributed or rollbackDistributed.
        const end = await tx.unsafe(prepared === undefined ? 'COMMIT' : 'PREPARE TRANSACTION ' + distributedName(prepared));
        if (end.command === 'ROLLBACK') {
            // A query failed and the program went on: the server ends such a transaction with a rollback.
            lost = clientError('COMMIT was rolled back by the server because the transaction was already aborted', 'ERR_POSTGRES_COMMIT_ROLLED_BACK');
            throw lost;
        }
        return r;
    } catch (e) {
        if (!conn.closed && e !== lost) await tx.unsafe('ROLLBACK').catch(() => {});
        throw e;
    } finally {
        over = true;
    }
}
/// The name of a distributed transaction as a literal; as Bun, one with a quote is refused.
function distributedName(name) {
    if (String(name).includes("'")) throw new Error('Distributed transaction name cannot contain single quotes.');
    return "'" + name + "'";
}
const invalidArgument = (message, code) => Object.defineProperty(new TypeError(message), 'code', { value: code, writable: true, configurable: true });
class ListenSubscription {
    constructor(channel, unlisten) {
        this.channel = channel;
        Object.defineProperty(this, kUnlisten, { value: unlisten });
    }
    unlisten() { return this[kUnlisten](); }
}
const kUnlisten = Symbol('unlisten');

function SQL(...args) {
    // A SQLite database (a file, or ":memory:") has an adapter of its own on bun:sqlite.
    const first = args[0];
    if (first === ':memory:' || (typeof first === 'string' && /^(?:sqlite|file):/i.test(first)) || first instanceof URL
        || (first && first.adapter === 'sqlite') || (args[1] && args[1].adapter === 'sqlite')) {
        const lite = require('bun/sql_sqlite');
        const options = lite.optionsOf(first, args[1]);
        if (options !== null)
            return lite.open(options, { makeSql, beginArguments, SQLiteError, SQLResultArray, SQLJSONParameter, modeOf: (s) => s.flags >> kModeShift });
    }
    const o = parseOptions(args[0], args[1]);
    const pool = new Pool(o);
    const hold = () => new Promise((resolve, reject) => pool.acquire((c, e) => {
        if (!c) return reject(e);
        c.held = true;
        resolve(c);
    }));
    const unhold = (c) => { c.held = false; pool.release(c); };
    // One held connection listens for all channels; it goes back to the pool with the last unlisten.
    const channels = new Map();
    let listener = null;
    const listen = async (channel, onnotify, onlisten) => {
        if (typeof channel !== 'string' || channel === '') throw bad('channel', 'non-empty string', channel);
        if (typeof onnotify !== 'function')
            throw invalidArgument('The "onnotify" argument must be of type function. Received ' + Bun.inspect(onnotify), 'ERR_INVALID_ARG_TYPE');
        if (listener === null) {
            listener = hold().then((conn) => {
                conn.onNotify = (name, payload) => { for (const fn of (channels.get(name) || []).slice()) fn(payload); };
                return makeSql(held(conn), pool, { conn });
            });
        }
        const on = await listener;
        const name = '"' + channel.replace(/"/g, '""') + '"';
        let fns = channels.get(channel);
        if (fns === undefined) {
            channels.set(channel, fns = []);
            await on.unsafe('LISTEN ' + name);
        }
        fns.push(onnotify);
        if (typeof onlisten === 'function') onlisten();
        return new ListenSubscription(channel, async () => {
            const i = fns.indexOf(onnotify);
            if (i < 0) return;
            fns.splice(i, 1);
            if (fns.length !== 0 || channels.get(channel) !== fns) return;
            channels.delete(channel);
            if (!on.conn.closed) await on.unsafe('UNLISTEN ' + name);
            if (channels.size === 0 && listener !== null) {
                listener = null;
                on.conn.onNotify = null;
                unhold(on.conn);
            }
        });
    };
    const reserve = async () => {
        const conn = await hold();
        const inner = held(conn);
        let released = false;
        // As Bun: a query on a reservation that was released fails.
        const run = (q) => (released ? q._reject(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED')) : inner(q));
        run.cancel = inner.cancel;
        const r = makeSql(run, pool, {});
        r.release = () => {
            if (released) return;
            released = true;
            unhold(conn);
        };
        r.close = r.end = async () => {
            released = true;
            conn.close();
        };
        r[Symbol.dispose] = r[Symbol.asyncDispose] = async () => r.release();
        r.begin = r.transaction = async (opts, fn) => transact(conn, pool, ...beginArguments(opts, fn));
        return r;
    };
    const run = (q, s) => pool.run(q, s);
    run.cancel = (q) => pool.cancel(q);
    run.pooled = o.max > 1;  // BEGIN may not run here
    // What the pool's sql, a transaction's and a reservation's all have.
    pool.common = {
        reserve,
        listen,
        notify(channel, payload = '') {
            if (typeof payload !== 'string')
                throw invalidArgument('The "payload" argument must be of type string. Received ' + (payload === null ? 'null' : typeof payload === 'object' ? 'an instance of ' + payload.constructor.name : 'type ' + typeof payload), 'ERR_INVALID_ARG_TYPE');
            return makeQuery(run, null, null, 'select pg_notify($1, $2)', [channel, payload]);
        },
        async beginDistributed(name, fn) {
            distributedName(name);
            if (typeof fn !== 'function') throw bad('fn', 'function', fn);
            const conn = await hold();
            try {
                return await transact(conn, pool, '', fn, name);
            } finally {
                unhold(conn);
            }
        },
        commitDistributed: async (name) => makeQuery(run, null, null, 'COMMIT PREPARED ' + distributedName(name)),
        rollbackDistributed: async (name) => makeQuery(run, null, null, 'ROLLBACK PREPARED ' + distributedName(name)),
    };
    pool.common.distributed = pool.common.beginDistributed;
    const sql = makeSql(run, pool, {
        async begin(opts, fn) {
            [opts, fn] = beginArguments(opts, fn);
            const conn = await hold();
            try {
                return await transact(conn, pool, opts, fn);
            } finally {
                unhold(conn);
            }
        },
        async connect() {
            unhold(await hold());
            return sql;
        },
        async close() { pool.close(); },
        async end() { pool.close(); },
        async [Symbol.asyncDispose]() { pool.close(); },
    });
    sql.transaction = sql.begin;
    return sql;
}
SQL.SQLError = SQLError;
Object.assign(SQL, { toCamel, fromCamel, toPascal, fromPascal, toKebab, fromKebab,
    camel: { column: { from: toCamel, to: fromCamel } }, pascal: { column: { from: toPascal, to: fromPascal } }, kebab: { column: { from: toKebab, to: fromKebab } } });
SQL.PostgresError = PostgresError;
SQL.MySQLError = MySQLError;
SQL.SQLiteError = SQLiteError;

let defaultSql = null;
module.exports = {
    SQL,
    get sql() { return defaultSql || (defaultSql = SQL()); },
};
