// Bun.sql and SQL (match-bun.md T13-05c): a PostgreSQL client on node:net (TLS through node:tls after an SSLRequest),
// the frontend/backend protocol 3.0 with SCRAM-SHA-256, MD5 or clear-text passwords. A query is a promise made by a
// tagged template, sent when awaited; its parameters go as text and the server infers their types. Results are rows as
// Bun gives them (int8 and numeric as strings, dates as Date, json parsed, bytea as Buffer) in an array with count and
// command. A pool of connections (max 10) serves the queries; begin, savepoint and reserve hold one.
'use strict';

const proto = native.proto;
const newPromise = native.promise, settle = native.settle, fail = native.fail;

// ---- errors ----
class SQLError extends Error {
    constructor(message) { super(message); Object.defineProperty(this, 'name', { value: 'SQLError', writable: true, configurable: true }); }
}
class PostgresError extends SQLError {
    constructor(message, fields) {
        super(message);
        Object.defineProperty(this, 'name', { value: 'PostgresError', writable: true, configurable: true });
        if (fields) Object.assign(this, fields);
    }
}
class MySQLError extends SQLError {}
class SQLiteError extends SQLError {}

const kErrorFields = { C: 'errno', D: 'detail', H: 'hint', S: 'severity', P: 'position', p: 'internalPosition',
    q: 'internalQuery', W: 'where', s: 'schema', t: 'table', c: 'column', d: 'dataType', n: 'constraint', F: 'file',
    R: 'routine' };
function serverError(fields) {
    const props = {};
    let message = 'Unknown error';
    for (const [k, v] of fields) {
        if (k === 'M') message = v;
        else if (kErrorFields[k]) props[kErrorFields[k]] = v;
        else if (k === 'V' && props.severity === undefined) props.severity = v;
    }
    props.code = props.errno === '42601' ? 'ERR_POSTGRES_SYNTAX_ERROR' : 'ERR_POSTGRES_SERVER_ERROR';
    return new PostgresError(message, props);
}
function clientError(message, code) {
    return new PostgresError(message, { code });
}

// ---- values: from text, by type ----
const kArrayOf = { 1000: 16, 1005: 21, 1007: 23, 1016: 20, 1021: 700, 1022: 701, 1009: 25, 1015: 1043, 1014: 1042,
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
    }
    const element = kArrayOf[oid];
    if (element !== undefined) return parseArray(text, element);
    return text;  // int8, numeric, text, uuid and the rest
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
const kArrayTypes = { bool: 1000, boolean: 1000, int2: 1005, smallint: 1005, int4: 1007, int: 1007, integer: 1007, int8: 1016,
    bigint: 1016, float4: 1021, real: 1021, float8: 1022, 'double precision': 1022, text: 1009, varchar: 1015, json: 199,
    jsonb: 3807, numeric: 1231, date: 1182, timestamp: 1115, timestamptz: 1185, uuid: 2951, bytea: 1001 };
function arrayElement(v, json) {
    if (v === null || v === undefined) return 'NULL';
    if (Array.isArray(v) && !json) return arrayLiteral(v, false);
    const s = json ? JSON.stringify(v) : String(encodeText(v));
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
function arrayLiteral(values, json) { return '{' + values.map((v) => arrayElement(v, json)).join(',') + '}'; }
function encodeText(v) {
    if (v instanceof Date) return v.toISOString();
    if (v instanceof Uint8Array || v instanceof ArrayBuffer) return '\\x' + Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : v).toString('hex');
    if (typeof v === 'boolean') return v ? 't' : 'f';
    if (Array.isArray(v)) return String(v);  // as Bun: an array is no array literal without sql.array
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
}
/// A parameter: [type oid (0: the server infers it), text or null].
function param(v) {
    if (v === null || v === undefined) return [0, null];
    if (v instanceof SQLArray) {
        // As Bun: with no type the elements go as json (strings keep their quotes in a text column).
        const t = v.type === undefined ? 199 : kArrayTypes[String(v.type).toLowerCase()] || 0;
        return [t, arrayLiteral(v.values, v.type === undefined)];
    }
    return [0, encodeText(v)];
}

// ---- building the text of a query ----
const quoteIdent = (name) => String(name).split('.').map((p) => '"' + p.replace(/"/g, '""') + '"').join('.');
class Helper {
    constructor(value, columns) { this.value = value; this.columns = columns; }
}
/// The text of a template whose values are all parameters, by its strings: made once for each template.
const kTexts = new WeakMap();
function allParams(values) {
    for (let k = 0; k < values.length; k++) {
        const v = values[k];
        if (typeof v === 'object' && v !== null && (v instanceof Helper || v instanceof Query)) return false;
    }
    return true;
}
/// The strings and values of a tagged template into text with $n, the values into params.
function build(strings, values, params) {
    let text = strings[0];
    for (let k = 0; k < values.length; k++) {
        const v = values[k];
        if (v instanceof Helper) text += helperText(v, text, params);
        else if (v instanceof Query && v._strings) {
            v._fragment = true;
            text += build(v._strings, v._values, params);
        } else {
            params.push(v);
            text += '$' + params.length;
        }
        text += strings[k + 1];
    }
    return text;
}
function helperText(h, before, params) {
    const v = h.value;
    const ref = (x) => { params.push(x); return '$' + params.length; };
    if (typeof v === 'string') return quoteIdent(v);
    if (Array.isArray(v) && (v.length === 0 || typeof v[0] !== 'object' || v[0] === null || v[0] instanceof Date))
        return '(' + v.map(ref).join(',') + ')';
    const rows = Array.isArray(v) ? v : [v];
    const columns = h.columns.length ? h.columns : Object.keys(rows[0]);
    if (/\bset\s*$/i.test(before))
        return columns.map((c) => quoteIdent(c) + ' = ' + ref(rows[0][c])).join(', ');
    return '(' + columns.map(quoteIdent).join(',') + ') values ' +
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

// ---- one connection ----
class Connection {
    constructor(options) {
        this.options = options;
        this.sock = null;
        this.rest = null;
        this.queue = [];        // queries sent, waiting for their results
        this.ready = null;      // the promise of the start
        this.closed = false;
        this.onClose = null;
        // Statements prepared on this connection, by text and parameter types: { name, fields } once described. A
        // query run again sends only Bind, Execute and Sync (no parse and plan at the server).
        this.statements = new Map();
        this.nextStatement = 0;
        this.head = 0;          // queue[head] is the query whose result comes next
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
            this.timer = o.connectionTimeout > 0 ? setTimeout(() => this.fail(clientError('Connection timeout after ' + o.connectionTimeout + 's',
                'ERR_POSTGRES_CONNECTION_TIMEOUT')), o.connectionTimeout * 1000) : null;
            sock.once('connect', () => {
                if (!o.tls) {
                    sock._direct((chunk) => this.data(chunk));
                    this.startup();
                    return;
                }
                // SSLRequest: 'S' and the TLS handshake on the same socket, or 'N' (refused).
                sock.write(Buffer.concat([int32(8), int32(80877103)]));
                sock.once('data', (b) => {
                    if (b[0] !== 0x53) return this.fail(clientError('The server does not support SSL connections', 'ERR_POSTGRES_TLS_NOT_AVAILABLE'));
                    const secure = require('node/tls').connect({ socket: sock, servername: o.hostname, ...(typeof o.tls === 'object' ? o.tls : {}) });
                    this.sock = secure;
                    secure.on('data', (chunk) => this.data(chunk));
                    secure.on('error', (e) => this.fail(clientError(e.message, 'ERR_POSTGRES_CONNECTION_CLOSED')));
                    secure.once('secureConnect', () => this.startup());
                });
            });
            sock.on('error', (e) => this.fail(clientError(e.message || 'Connection failed', 'ERR_POSTGRES_CONNECTION_CLOSED')));
            sock.on('close', () => this.fail(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED')));
        });
        return this.ready;
    }
    startup() {
        const o = this.options;
        const body = Buffer.concat([int32(196608), cstr('user'), cstr(o.username), cstr('database'), cstr(o.database),
            cstr('client_encoding'), cstr('UTF8'), Buffer.from([0])]);
        this.sock.write(Buffer.concat([int32(body.length + 4), body]));
    }
    fail(error) {
        if (this.closed) return;
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        if (this.startFail) { const f = this.startFail; this.startFail = null; f(error); }
        const waiting = this.queue.slice(this.head);
        this.queue = [];
        this.head = 0;
        this.pending = [];
        for (const q of waiting) q.query._reject(error);
        if (this.sock) this.sock.destroy();
        if (this.onClose) this.onClose(this);
    }
    close() {
        if (this.closed) return;
        this.flush();
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        if (this.sock && !this.sock.destroyed) this.sock.end(frame('X', Buffer.alloc(0)));
        if (this.onClose) this.onClose(this);
    }
    data(chunk) {
        const b = this.rest === null ? chunk : Buffer.concat([this.rest, chunk]);
        let at = 0;
        for (;;) {
            // A query's result in C++ (proto.pgParse): its rows made there; it stops at a message that is read here.
            const q = this.queue[this.head];
            if (q !== undefined && this.startDone === null) {
                const st = q.stmt;
                const mode = q.query._mode;
                const known = mode !== 'raw' && st !== null && st.keys !== null;
                const r = proto.pgParse(b, at, known ? st.keys : null, known ? st.oids : null, mode === 'values' ? 1 : 0, q.rows);
                at = r[0];
                if (r[2] !== undefined) { q.command = r[2]; q.count = r[3]; }
                if (r[1] === 1) { this.finish(q); continue; }
                if (r[1] === 0) break;
            }
            if (b.length - at < 5) break;
            const len = b.readInt32BE(at + 1);
            if (b.length - at < len + 1) break;
            this.message(b[at], b, at + 5, at + 1 + len);
            at += len + 1;
        }
        this.rest = at < b.length ? Buffer.from(b.subarray(at)) : null;
    }
    /// The query at the head has its result (ReadyForQuery).
    finish(q) {
        this.queue[this.head++] = undefined;
        if (this.head === this.queue.length) {
            this.queue = [];
            this.head = 0;
        } else if (this.head > 4096 && this.head * 2 > this.queue.length) {
            this.queue = this.queue.slice(this.head);
            this.head = 0;
        }
        const st = q.stmt;
        if (q.error) {
            // A statement that failed to prepare is not used again.
            if (q.key !== null && st !== null && st.keys === null) this.statements.delete(q.key);
            q.query._reject(q.error);
            return;
        }
        if (st !== null && st.jsCols !== null && st.jsCols.length && q.query._mode !== 'raw') {
            // The types whose values the JavaScript makes (dates, bytea, arrays) come from C++ as text.
            const object = q.query._mode === 'object';
            for (const row of q.rows)
                for (const k of st.jsCols) {
                    const at = object ? st.keys[k] : k;
                    if (row[at] !== null) row[at] = decodeValue(st.fields[k][1], row[at]);
                }
        }
        q.query._resolveRows(q);
    }
    /// One message: its type and its body, b[s..e) (no view made of it).
    message(type, b, s, e) {
        switch (type) {
            case 0x52: return this.auth(b.subarray(s, e));                       // R authentication
            case 0x53: case 0x4b: case 0x4e: case 0x41: return;      // S parameter, K key data, N notice, A notification
            case 0x5a: {                                             // Z ready for query
                if (this.startDone) {
                    if (this.timer) clearTimeout(this.timer);
                    const done = this.startDone;
                    this.startDone = null;
                    this.startFail = null;
                    done();
                    return;
                }
                const q = this.queue[this.head];
                if (q) this.finish(q);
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
                    this.close();
                    return;
                }
                if (this.queue[this.head]) this.queue[this.head].error = err;
                return;
            }
        }
        const q = this.queue[this.head];
        if (!q) return;
        switch (type) {
            case 0x54: {                                             // T row description
                const n = b.readInt16BE(s);
                let i = s + 2;
                q.fields = new Array(n);
                for (let k = 0; k < n; k++) {
                    const end = b.indexOf(0, i);
                    const name = b.toString('utf8', i, end);
                    i = end + 1;
                    q.fields[k] = [name, b.readInt32BE(i + 6)];
                    i += 18;
                }
                q.described = true;
                if (q.stmt !== null) describe(q.stmt, q.fields);
                return;
            }
            case 0x6e:                                               // n no data
                q.described = true;
                if (q.stmt !== null) describe(q.stmt, []);
                return;
            case 0x44: {                                             // D data row
                const n = b.readInt16BE(s);
                let i = s + 2;
                const mode = q.query._mode;
                const fields = q.stmt !== null && q.stmt.fields !== null ? q.stmt.fields : q.fields;
                const row = mode === 'object' ? {} : new Array(n);
                for (let k = 0; k < n; k++) {
                    const len = b.readInt32BE(i);
                    i += 4;
                    let v = null;
                    if (len >= 0) {
                        v = mode === 'raw' ? Buffer.from(b.subarray(i, i + len))
                            : decodeValue(fields[k][1], b.toString('utf8', i, i + len));
                        i += len;
                    }
                    if (mode === 'object') row[fields[k][0]] = v;
                    else row[k] = v;
                }
                q.rows.push(row);
                return;
            }
            case 0x43: {                                             // C command complete
                const parts = b.toString('utf8', s, e - 1).split(' ');
                q.command = parts[0] === 'CREATE' || parts[0] === 'DROP' || parts[0] === 'ALTER' ? parts.slice(0, 2).join(' ') : parts[0];
                const last = Number(parts[parts.length - 1]);
                q.count = Number.isNaN(last) ? 0 : last;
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
    run(query) {
        if (this.closed) return query._reject(clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        const entry = { query, rows: [], fields: [], error: null, command: '', count: 0, described: false, stmt: null, key: null };
        const text = query._text, params = query._params;
        this.queue.push(entry);
        if (query._strings !== null && query._simple) {
            this.pending.push(3, null, text, null, null);
            this.schedule();
            return;
        }
        // Strings, finite numbers, booleans and null go to C++ as they are; anything else is text first, here.
        let p = params, types = null;
        for (let i = 0; i < p.length; i++) {
            const v = p[i];
            if (v === null || v === undefined || typeof v === 'string' || typeof v === 'boolean' ||
                (typeof v === 'number' && v - v === 0)) continue;
            if (p === params) p = params.slice();
            const encoded = param(v);
            p[i] = encoded[1];
            if (encoded[0] !== 0) {
                if (types === null) types = new Array(p.length).fill(0);
                types[i] = encoded[0];
            }
        }
        // With no types the text is the key (no string is made); the same text with another number of parameters
        // gets a key of its own.
        let key = types === null ? text : text + '\0' + types.join(',');
        let st = this.statements.get(key);
        if (st !== undefined && st.np !== p.length) {
            key = text + '\0' + p.length;
            st = this.statements.get(key);
        }
        if (st !== undefined) {
            // Prepared, or being prepared by a query ahead of this one: the server reads the messages in order.
            entry.stmt = st;
            this.pending.push(2, st.name, null, p, null);
        } else {
            // Named (and kept) while the connection has fewer than 256; unnamed after.
            const name = this.statements.size < 256 ? 'p' + ++this.nextStatement : '';
            st = { name, np: p.length, fields: null, keys: null, oids: null, jsCols: null };
            entry.stmt = st;
            if (name) {
                this.statements.set(key, st);
                entry.key = key;
            }
            this.pending.push(1, name, text, p, types);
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
        if (this.pending.length === 0 || this.closed || !this.sock) return;
        const list = this.pending;
        this.pending = [];
        const bytes = proto.pgEncode(list);
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
        if (this.sock._writeDirect !== undefined && !this.options.tls) this.sock._writeDirect(data);
        else this.sock.write(data);
    }
}

/// A statement's columns as C++ reads its rows: the names, and the types it decodes (0: text, which the JavaScript
/// decodes afterwards for jsCols, or passes on).
const kNativeTypes = new Set([16, 21, 23, 26, 700, 701, 114, 3802]);
const kJsTypes = new Set([1082, 1114, 1184, 17]);  // date, timestamp, timestamptz, bytea (and the arrays)
function describe(st, fields) {
    st.fields = fields;
    st.keys = fields.map((f) => f[0]);
    st.oids = fields.map((f) => (kNativeTypes.has(f[1]) ? f[1] : 0));
    st.jsCols = [];
    fields.forEach((f, k) => { if (kJsTypes.has(f[1]) || kArrayOf[f[1]] !== undefined) st.jsCols.push(k); });
}

// ---- queries ----
class Query extends Promise {
    static get [Symbol.species]() { return Promise; }
    _start() {
        if (this._started) return;
        this._started = true;
        if (this._fragment) return;
        try {
            if (this._text === undefined) {
                const strings = this._strings, values = this._values;
                if (allParams(values)) {
                    let text = kTexts.get(strings);
                    if (text === undefined) {
                        text = build(strings, values, []);
                        kTexts.set(strings, text);
                    }
                    this._text = text;
                    this._params = values;
                } else {
                    const params = [];
                    this._text = build(strings, values, params);
                    this._params = params;
                }
            }
        } catch (e) {
            this._reject(e);
            return;
        }
        this._target(this);
    }
    _resolveRows(entry) {
        const rows = entry.rows;
        rows.count = entry.count;
        rows.command = entry.command;
        rows.lastInsertRowid = null;
        rows.affectedRows = null;
        this._resolve(rows);
    }
    // The resolving functions hold the query, so the query lets go of them: no cycle is left for the collector.
    _resolve(v) { this._settled = true; settle(this, v); }
    _reject(e) { this._settled = true; fail(this, e); }
    then(onFulfilled, onRejected) {
        this._start();
        return super.then(onFulfilled, onRejected);
    }
    execute() { this._start(); return this; }
    values() { this._mode = 'values'; return this; }
    raw() { this._mode = 'raw'; return this; }
    simple() { this._simple = true; return this; }
    cancel() { this._cancelled = true; return this; }
    get active() { return this._started && !this._settled; }
    get cancelled() { return Boolean(this._cancelled); }
}
// One executor for all queries: it leaves the resolving functions here for makeQuery.
let madeResolve, madeReject;
const executor = (a, b) => { madeResolve = a; madeReject = b; };
/// A query of a template (strings and values), or of a text and its parameters (strings null).
function makeQuery(target, strings, values, unsafeText, unsafeParams) {
    const q = newPromise();
    Object.setPrototypeOf(q, Query.prototype);
    q._target = target;
    q._mode = 'object';
    q._simple = false;
    q._started = false;
    q._strings = strings;
    q._values = values;
    q._text = unsafeText;
    q._params = unsafeText !== undefined ? unsafeParams || [] : undefined;
    return q;
}

// ---- options ----
function parseOptions(url, options) {
    if (url && typeof url === 'object' && !(url instanceof URL)) { options = url; url = undefined; }
    options = options || {};
    const env = process.env;
    url = url || options.url || env.POSTGRES_URL || env.DATABASE_URL || env.PGURL || env.PG_URL;
    const o = {
        hostname: options.hostname || options.host || env.PGHOST || 'localhost',
        port: Number(options.port || env.PGPORT || 5432),
        username: options.username || options.user || env.PGUSER || env.USER || 'postgres',
        password: options.password || options.pass || env.PGPASSWORD || '',
        database: options.database || options.db || env.PGDATABASE || '',
        tls: options.tls || options.ssl || false,
        max: options.max || 10,
        connectionTimeout: options.connectionTimeout ?? options.connection_timeout ?? 30,
    };
    if (url) {
        const u = new URL(String(url));
        if (u.hostname) o.hostname = decodeURIComponent(u.hostname);
        if (u.port) o.port = Number(u.port);
        if (u.username) o.username = decodeURIComponent(u.username);
        if (u.password) o.password = decodeURIComponent(u.password);
        if (u.pathname.length > 1) o.database = decodeURIComponent(u.pathname.slice(1));
        const mode = u.searchParams.get('sslmode');
        if (mode && mode !== 'disable') o.tls = true;
    }
    if (!o.database) o.database = o.username;
    return o;
}

// ---- the pool and the sql function ----
class Pool {
    constructor(options) {
        this.options = options;
        this.all = [];
        this.idle = [];
        this.waiting = [];      // who waits for a connection
        this.closed = false;
    }
    /// Gives use(connection) a connection, or use(null, error).
    acquire(use) {
        if (this.closed) return use(null, clientError('Connection closed', 'ERR_POSTGRES_CONNECTION_CLOSED'));
        while (this.idle.length) {
            const c = this.idle.pop();
            if (!c.closed) return use(c);
        }
        if (this.all.length < this.options.max) {
            const conn = new Connection(this.options);
            this.all.push(conn);
            conn.onClose = (x) => {
                this.drop(x);
                const i = this.idle.indexOf(x);
                if (i >= 0) this.idle.splice(i, 1);
            };
            conn.open().then(() => use(conn), (e) => { this.drop(conn); use(null, e); });
            return;
        }
        this.waiting.push(use);
    }
    drop(c) {
        const i = this.all.indexOf(c);
        if (i >= 0) this.all.splice(i, 1);
    }
    release(c) {
        if (c.closed) return;
        const next = this.waiting.shift();
        if (next) next(c);
        else this.idle.push(c);
    }
    /// One query on any connection. When every connection is in use and no more may be opened, it goes behind the
    /// queries already sent on the least busy one that no transaction or reservation holds (pipelining: the server
    /// answers in order).
    run(query) {
        const all = this.all;
        if (!this.closed && this.idle.length === 0 && all.length >= this.options.max) {
            let best = null;
            for (let i = 0; i < all.length; i++) {
                const c = all[i];
                if (!c.held && !c.closed && c.ready && !c.startDone && (best === null || c.queue.length - c.head < best.queue.length - best.head)) best = c;
            }
            if (best !== null) {
                best.run(query);
                return;
            }
        }
        this.acquire((c, err) => {
            if (!c) return query._reject(err);
            const done = () => this.release(c);
            query.then(done, done);
            c.run(query);
        });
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
        return new Helper(strings, values);
    }
    sql.unsafe = (text, params) => makeQuery(run, null, null, String(text), params);
    sql.array = (values, type) => new SQLArray(values, type);
    sql.file = async (path, params) => makeQuery(run, null, null, await require('node/fs').promises.readFile(path, 'utf8'), params);
    sql.options = pool.options;
    sql.flush = () => {};
    Object.assign(sql, extra);
    return sql;
}

/// The runner of a connection held for a transaction or a reservation: its queries go one after another.
function held(conn) {
    let chain = Promise.resolve();
    return (query) => {
        const prev = chain;
        chain = new Promise((done) => {
            prev.then(() => {
                const fin = () => done();
                query.then(fin, fin);
                conn.run(query);
            });
        });
    };
}

function SQL(url, options) {
    const o = parseOptions(url, options);
    const pool = new Pool(o);
    const hold = () => new Promise((resolve, reject) => pool.acquire((c, e) => {
        if (!c) return reject(e);
        c.held = true;
        resolve(c);
    }));
    const unhold = (c) => { c.held = false; pool.release(c); };
    const extra = {
        async begin(opts, fn) {
            if (typeof opts === 'function') { fn = opts; opts = ''; }
            const conn = await hold();
            const run = held(conn);
            const tx = makeSql(run, pool, {});
            let n = 0;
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
            try {
                await tx.unsafe('BEGIN' + (opts ? ' ' + opts : ''));
                let r = await fn(tx);
                if (Array.isArray(r)) r = await Promise.all(r);
                await tx.unsafe('COMMIT');
                return r;
            } catch (e) {
                if (!conn.closed) await tx.unsafe('ROLLBACK').catch(() => {});
                throw e;
            } finally {
                unhold(conn);
            }
        },
        async reserve() {
            const conn = await hold();
            const r = makeSql(held(conn), pool, {});
            r.release = () => unhold(conn);
            r[Symbol.dispose] = r.release;
            return r;
        },
        async connect() {
            unhold(await hold());
        },
        async close() { pool.close(); },
        async end() { pool.close(); },
    };
    extra.transaction = extra.begin;
    return makeSql((q) => pool.run(q), pool, extra);
}
SQL.SQLError = SQLError;
SQL.PostgresError = PostgresError;
SQL.MySQLError = MySQLError;
SQL.SQLiteError = SQLiteError;

let defaultSql = null;
module.exports = {
    SQL,
    get sql() { return defaultSql || (defaultSql = SQL()); },
};
