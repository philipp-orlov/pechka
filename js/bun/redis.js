// Bun.redis and RedisClient (match-bun.md T13-09b): a Redis/Valkey client on node:net and node:tls, speaking RESP3
// (HELLO 3), with Bun's replies: maps as objects, doubles as numbers, EXISTS, SISMEMBER and HEXISTS as booleans.
// Commands made in one turn go out in one write, and their replies come back in order; a client that subscribed
// takes no other command (Bun's subscriber mode).
'use strict';

const kIncomplete = Symbol('incomplete');

function redisError(message, code) {
    const e = new Error(message);
    Object.defineProperty(e, 'name', { value: 'RedisError', writable: true, configurable: true });
    Object.defineProperty(e, 'code', { value: code, writable: true, configurable: true });
    return e;
}
const closedError = () => redisError('Connection has failed', 'ERR_REDIS_CONNECTION_CLOSED');

/// A server's error reply (also inside an array, as EXEC gives them).
class ServerError {
    constructor(text) { this.text = text; }
    toError() { return redisError(this.text, 'ERR_REDIS_INVALID_RESPONSE'); }
}
/// An out-of-band push (RESP3 '>'): pub/sub messages and subscription replies.
class Push {
    constructor(items) { this.items = items; }
}

// ---- the reply parser: reads one value at P in B, or gives kIncomplete with P left where it was ----
let B = null, P = 0;
const text = native.text;
/// The index of the CR at or after `from` in B, or -1.
function crAt(from) {
    const len = B.length;
    for (let i = from; i < len; i++) if (B[i] === 13) return i;
    return -1;
}
/// The integer in B from `from` to `end`: read digit by digit when it is exact that way (up to 15 digits).
function intAt(from, end) {
    if (end - from > 15) return Number(text.decodeLatin1(B, from, end, false));
    let i = from, neg = false, n = 0;
    if (B[i] === 45) { neg = true; i++; }
    for (; i < end; i++) n = n * 10 + (B[i] - 48);
    return neg ? -n : n;
}
function lineText(from, end) { return text.decodeLatin1(B, from, end, false); }
function readDouble(t) {
    if (t === 'inf') return Infinity;
    if (t === '-inf') return -Infinity;
    if (t === 'nan') return NaN;
    return Number(t);
}
function read(asBuffer) {
    if (P >= B.length) return kIncomplete;
    const type = B[P];
    const end = crAt(P + 1);
    if (end < 0 || end + 1 >= B.length) return kIncomplete;
    const next = end + 2;
    switch (type) {
        case 43: { const v = lineText(P + 1, end); P = next; return v; }                  // + simple string
        case 45: { const v = lineText(P + 1, end); P = next; return new ServerError(v); } // - error
        case 58: { const v = intAt(P + 1, end); P = next; return v; }       // : integer
        case 95: P = next; return null;                                      // _ null
        case 44: { const v = readDouble(lineText(P + 1, end)); P = next; return v; }      // , double
        case 35: P = next; return B[end - 1] === 116;                        // # boolean ('t')
        case 40: { const v = BigInt(lineText(P + 1, end)); P = next; return v; }          // ( big number
        case 36: case 61: case 33: {                                         // $ bulk, = verbatim, ! bulk error
            const n = intAt(P + 1, end);
            if (n < 0) { P = next; return null; }
            if (next + n + 2 > B.length) return kIncomplete;
            let v = asBuffer && type === 36 ? Buffer.from(B.subarray(next, next + n)) : text.decodeUtf8(B, next, next + n, false, false);
            P = next + n + 2;
            if (type === 61) v = v.slice(4);  // "txt:"
            return type === 33 ? new ServerError(v) : v;
        }
        case 42: case 126: case 62: {                           // * array, ~ set, > push
            const n = intAt(P + 1, end);
            const start = P;
            P = next;
            if (n < 0) return null;
            const out = new Array(n);
            for (let i = 0; i < n; i++) {
                const v = read(asBuffer);
                if (v === kIncomplete) { P = start; return kIncomplete; }
                out[i] = v;
            }
            return type === 62 ? new Push(out) : out;
        }
        case 37: case 124: {                                     // % map, | attribute
            const n = intAt(P + 1, end);
            const start = P;
            P = next;
            const out = Object.create(null);
            for (let i = 0; i < n; i++) {
                const k = read(false);
                if (k === kIncomplete) { P = start; return kIncomplete; }
                const v = read(asBuffer);
                if (v === kIncomplete) { P = start; return kIncomplete; }
                out[String(k)] = v;
            }
            if (type === 37) return out;
            const v = read(asBuffer);  // an attribute comes before the value it describes, which is the reply
            if (v === kIncomplete) { P = start; return kIncomplete; }
            return v;
        }
    }
    throw redisError('Invalid response from the server', 'ERR_REDIS_INVALID_RESPONSE');
}

// ---- commands to bytes ----
function argBytes(a) {
    if (typeof a === 'string') return a;
    if (typeof a === 'number' || typeof a === 'bigint' || typeof a === 'boolean') return String(a);
    if (a instanceof ArrayBuffer) return Buffer.from(a);
    if (ArrayBuffer.isView(a)) return Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    if (a === null || a === undefined) throw redisError('Invalid argument: ' + a, 'ERR_INVALID_ARG_TYPE');
    return String(a);
}
/// The bytes of a string in UTF-8: its length when it is all ASCII.
function byteLength(s) {
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 127) return Buffer.byteLength(s);
    return s.length;
}
/// A command of strings and numbers (the usual one) as text; anything else as `encodeParts` makes it.
function encode(name, args) {
    let body = '$' + name.length + '\r\n' + name + '\r\n';
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        let s;
        if (typeof a === 'string') s = a;
        else if (typeof a === 'number') s = String(a);
        else return encodeParts(name, args);
        body += '$' + byteLength(s) + '\r\n' + s + '\r\n';
    }
    return '*' + (args.length + 1) + '\r\n' + body;
}
function encodeParts(name, args) {
    const parts = [name];
    for (const a of args) {
        if (Array.isArray(a)) for (const x of a) parts.push(argBytes(x));
        else parts.push(argBytes(a));
    }
    let text = '*' + parts.length + '\r\n';
    let bytes = null;  // set once an argument is binary
    for (const p of parts) {
        if (typeof p === 'string') {
            text += '$' + Buffer.byteLength(p) + '\r\n' + p + '\r\n';
        } else {
            if (bytes === null) bytes = [];
            bytes.push(Buffer.from(text + '$' + p.length + '\r\n'), p);
            text = '\r\n';
        }
    }
    if (bytes === null) return text;
    bytes.push(Buffer.from(text));
    return Buffer.concat(bytes);
}

function parseUrl(url) {
    const u = new URL(url.includes('://') ? url : 'redis://' + url);
    const tls = u.protocol === 'rediss:' || u.protocol === 'valkeys:';
    return {
        tls,
        host: u.hostname || 'localhost',
        port: u.port ? Number(u.port) : 6379,
        username: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || ''),
        db: u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    };
}

// A command's promise: made and settled by the runtime, with no resolving functions.
const newPromise = native.promise, settle = native.settle, fail = native.fail;

const toBool = (v) => v === true || v > 0;
// Commands a client in subscriber mode may still send.
const kSubscriberCommands = new Set(['SUBSCRIBE', 'UNSUBSCRIBE', 'PSUBSCRIBE', 'PUNSUBSCRIBE', 'PING', 'QUIT', 'RESET']);

class RedisClient {
    constructor(url, options) {
        if (url === undefined || url === null) url = process.env.REDIS_URL || process.env.VALKEY_URL || 'redis://localhost:6379';
        this._url = String(url);
        this._options = options || {};
        this._target = parseUrl(this._url);
        this._sock = null;
        this._state = 0;           // 0 not connected, 1 connecting, 2 open, 3 closed by the program
        this._connecting = null;   // the promise of connect() while it is under way
        this._queue = [];          // commands waiting for their replies, in order: { promise, map, buffer, expect }
        this._out = [];            // what this turn's commands write, sent together
        this._flushQueued = false;
        this._rest = null;         // bytes of a reply not complete yet
        this._channels = new Map();  // channel -> Set of listeners
        this._patterns = new Map();
        this.onconnect = null;
        this.onclose = null;
    }
    get connected() { return this._state === 2; }
    get bufferedAmount() { return 0; }

    connect() {
        if (this._state === 2) return Promise.resolve();
        if (this._connecting) return this._connecting;
        if (this._state === 3) this._state = 0;
        this._state = 1;
        const t = this._target;
        const tlsOptions = this._options.tls;
        this._connecting = new Promise((resolve, reject) => {
            const useTls = t.tls || Boolean(tlsOptions);
            const sock = useTls
                ? require('node/tls').connect({ host: t.host, port: t.port, servername: t.host,
                    ...(typeof tlsOptions === 'object' ? tlsOptions : {}) })
                : require('node/net').connect({ host: t.host, port: t.port });
            this._sock = sock;
            let opened = false;
            const timeout = this._options.connectionTimeout ?? 10000;
            const timer = timeout > 0 ? setTimeout(() => sock.destroy(redisError('Connection timeout reached after ' + timeout + 'ms',
                'ERR_REDIS_CONNECTION_TIMEOUT')), timeout) : null;
            sock.setNoDelay(true);
            sock.on(useTls ? 'secureConnect' : 'connect', () => {
                if (timer) clearTimeout(timer);
                // HELLO 3 (with AUTH) first, then the database; the program's commands follow.
                const hello = ['3'];
                if (t.password || t.username) hello.push('AUTH', t.username || 'default', t.password);
                const handshake = [this._internal('HELLO', hello)];
                if (t.db) handshake.push(this._internal('SELECT', [String(t.db)]));
                this._flush();
                Promise.all(handshake).then(() => {
                    opened = true;
                    this._state = 2;
                    this._connecting = null;
                    this._flush();  // what was asked while the handshake's replies came in
                    if (typeof this.onconnect === 'function') this.onconnect();
                    resolve();
                }, (e) => {
                    sock.destroy();
                    reject(e);
                });
            });
            sock.on('data', (chunk) => this._data(chunk));
            sock.on('error', () => {});
            sock.on('close', () => {
                if (timer) clearTimeout(timer);
                const wasOpen = opened;
                this._sock = null;
                this._rest = null;
                const err = this._state === 3 || wasOpen ? closedError()
                    : redisError('Max reconnection attempts reached', 'ERR_REDIS_CONNECTION_CLOSED');
                if (this._state !== 3) this._state = 0;
                this._connecting = null;
                this._out = [];
                const waiting = this._queue;
                this._queue = [];
                for (const q of waiting) fail(q.promise, err);
                if (!wasOpen) reject(err);
                else if (typeof this.onclose === 'function') this.onclose(err);
            });
        });
        return this._connecting;
    }

    close() {
        if (this._state === 3) return;
        const open = this._sock !== null;
        this._state = 3;
        this._channels.clear();
        this._patterns.clear();
        if (open) this._sock.destroy();
    }

    async duplicate() {
        const d = new RedisClient(this._url, this._options);
        await d.connect();
        return d;
    }

    /// A command of the handshake: written ahead of what waits.
    _internal(name, args) {
        const promise = newPromise();
        this._queue.unshift({ promise, map: null, buffer: false, expect: 0 });
        this._out.unshift(encode(name, args));
        return promise;
    }

    _send(name, args, map, buffer, method) {
        if (this._state === 3) return Promise.reject(closedError());
        if ((this._channels.size || this._patterns.size) && !kSubscriberCommands.has(name))
            return Promise.reject(redisError('RedisClient.prototype.' + (method || name.toLowerCase()) + ' cannot be called while in subscriber mode.',
                'ERR_REDIS_INVALID_STATE'));
        let bytes;
        try { bytes = encode(name, args); } catch (e) { return Promise.reject(e); }
        const promise = newPromise();
        this._queue.push({ promise, map, buffer, expect: 0 });
        this._out.push(bytes);
        this._schedule();
        return promise;
    }
    _schedule() {
        if (this._state === 2) {
            if (!this._flushQueued) {
                this._flushQueued = true;
                queueMicrotask(() => { this._flushQueued = false; this._flush(); });
            }
            return;
        }
        if (this._state === 0) this.connect().catch(() => {});  // its failure rejects the waiting commands
    }
    _flush() {
        if (this._sock === null || this._out.length === 0) return;
        const out = this._out;
        this._out = [];
        if (out.every((x) => typeof x === 'string')) this._sock.write(out.join(''));
        else this._sock.write(Buffer.concat(out.map((x) => (typeof x === 'string' ? Buffer.from(x) : x))));
    }

    _data(chunk) {
        B = this._rest === null ? chunk : Buffer.concat([this._rest, chunk]);
        P = 0;
        for (;;) {
            const head = this._queue[0];
            const start = P;
            const v = read(head !== undefined && head.buffer);
            if (v === kIncomplete) { P = start; break; }
            if (v instanceof Push) { this._push(v.items); continue; }
            const q = this._queue.shift();
            if (q === undefined) continue;
            if (v instanceof ServerError) fail(q.promise, v.toError());
            else if (q.map === null) settle(q.promise, v);
            else {
                let out;
                try { out = q.map(v); } catch (e) { fail(q.promise, e); continue; }
                settle(q.promise, out);
            }
        }
        this._rest = P < B.length ? Buffer.from(B.subarray(P)) : null;
        B = null;
    }

    _push(items) {
        const kind = String(items[0]).toLowerCase();
        if (kind === 'message' || kind === 'smessage') {
            const set = this._channels.get(String(items[1]));
            if (set) for (const fn of set) fn(items[2], items[1]);
            return;
        }
        if (kind === 'pmessage') {
            const set = this._patterns.get(String(items[1]));
            if (set) for (const fn of set) fn(items[3], items[2], items[1]);
            return;
        }
        // subscribe, unsubscribe, psubscribe, punsubscribe: one for each channel, the reply to the command.
        const q = this._queue[0];
        if (q === undefined || q.expect === 0) return;
        if (--q.expect === 0) {
            this._queue.shift();
            settle(q.promise, items[2]);
        }
    }

    _subscription(name, map, channels, listener) {
        const list = Array.isArray(channels) ? channels.map(String) : [String(channels)];
        if (typeof listener === 'function') {
            for (const c of list) {
                let set = map.get(c);
                if (!set) map.set(c, (set = new Set()));
                set.add(listener);
            }
        }
        if (this._state === 3) return Promise.reject(closedError());
        const promise = newPromise();
        this._queue.push({ promise, map: null, buffer: false, expect: list.length });
        this._out.push(encode(name, list));
        this._schedule();
        return promise;
    }
    subscribe(channels, listener) { return this._subscription('SUBSCRIBE', this._channels, channels, listener); }
    psubscribe(patterns, listener) { return this._subscription('PSUBSCRIBE', this._patterns, patterns, listener); }
    _unsubscription(name, map, channels, listener) {
        let list;
        if (channels === undefined) {
            list = [...map.keys()];
            map.clear();
        } else {
            list = [];
            for (const c of (Array.isArray(channels) ? channels : [channels]).map(String)) {
                const set = map.get(c);
                if (set && typeof listener === 'function') {
                    set.delete(listener);
                    if (set.size) continue;
                }
                map.delete(c);
                list.push(c);
            }
        }
        if (list.length === 0 || this._sock === null) return Promise.resolve();
        const promise = newPromise();
        this._queue.push({ promise, map: null, buffer: false, expect: list.length });
        this._out.push(encode(name, list));
        this._schedule();
        return promise;
    }
    unsubscribe(channels, listener) { return this._unsubscription('UNSUBSCRIBE', this._channels, channels, listener); }
    punsubscribe(patterns, listener) { return this._unsubscription('PUNSUBSCRIBE', this._patterns, patterns, listener); }

    send(command, args) { return this._send(String(command).toUpperCase(), Array.isArray(args) ? args : [], null, false, 'send'); }
    getBuffer(key) { return this._send('GET', [key], null, true, 'getBuffer'); }
    ping(message) { return this._send('PING', message === undefined ? [] : [message], null, false, 'ping'); }
}

// The commands Bun's RedisClient has as methods; those named here convert the reply.
const kMaps = { exists: toBool, sismember: toBool, hexists: toBool };
const kCommands = ('append bitcount blmove blmpop blpop brpop brpoplpush bzmpop bzpopmax bzpopmin copy decr decrby del dump ' +
    'exists expire expireat expiretime get getbit getdel getex getrange getset hdel hexists hexpire hexpireat hexpiretime hget ' +
    'hgetall hgetdel hgetex hincrby hincrbyfloat hkeys hlen hmget hmset hpersist hpexpire hpexpireat hpexpiretime hpttl ' +
    'hrandfield hscan hset hsetex hsetnx hstrlen httl hvals incr incrby incrbyfloat keys lindex linsert llen lmove lmpop lpop ' +
    'lpos lpush lpushx lrange lrem lset ltrim mget mset msetnx persist pexpire pexpireat pexpiretime pfadd psetex pttl ' +
    'publish pubsub randomkey rename renamenx rpop rpoplpush rpush rpushx sadd scan scard script sdiff sdiffstore select set ' +
    'setbit setex setnx setrange sinter sintercard sinterstore sismember smembers smismember smove spop spublish srandmember ' +
    'srem sscan strlen substr sunion sunionstore touch ttl type unlink zadd zcard zcount zdiff zdiffstore zincrby zinter ' +
    'zintercard zinterstore zlexcount zmpop zmscore zpopmax zpopmin zrandmember zrange zrangebylex zrangebyscore zrangestore ' +
    'zrank zrem zremrangebylex zremrangebyrank zremrangebyscore zrevrange zrevrangebylex zrevrangebyscore zrevrank zscan ' +
    'zscore zunion zunionstore').split(' ');
for (const method of kCommands) {
    const name = method.toUpperCase();
    const map = kMaps[method] || null;
    Object.defineProperty(RedisClient.prototype, method, {
        value: { [method](...args) { return this._send(name, args, map, false, method); } }[method],
        writable: true,
        configurable: true,
    });
}

let defaultClient = null;
module.exports = {
    RedisClient,
    get redis() { return defaultClient || (defaultClient = new RedisClient()); },
};
