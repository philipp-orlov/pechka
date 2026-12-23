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
    toError() { return redisError(this.text, 'ERR_REDIS_SERVER_ERROR'); }  // Bun 1.4.5's code for a server's error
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

// ---- commands to bytes: proto.respEncode, a turn's commands at once ----
const proto = native.proto, nnet = native.net;
/// An argument the server cannot be sent: null and undefined, as Bun.
function checkArgs(args) {
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === null || a === undefined) throw redisError('Invalid argument: ' + a, 'ERR_INVALID_ARG_TYPE');
        if (Array.isArray(a)) checkArgs(a);
        else if (a instanceof Blob) throw redisError('A Blob or a file cannot be an argument: await its bytes() first', 'ERR_INVALID_ARG_TYPE');
    }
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

const wantsBuffer = (o) => typeof o === 'object' && o !== null && o.buffer === true && !ArrayBuffer.isView(o);

class RedisClient {
    constructor(url, options) {
        if (url === undefined || url === null || url === '') url = process.env.REDIS_URL || process.env.VALKEY_URL || 'redis://localhost:6379';
        this._url = String(url);
        this._options = options || {};
        this._target = parseUrl(this._url);
        this._sock = null;
        this._plain = false;
        this._state = 0;           // 0 not connected, 1 connecting, 2 open, 3 closed by the program
        this._connecting = null;   // the promise of connect() while it is under way
        // Commands waiting for their replies, in order, from the head: a promise (a plain reply settles it in
        // proto.respParse) or { promise, map, buffer, expect } for one the JavaScript reads.
        // Its first value is the head: the index of the command whose reply comes next. C++ settles replies in this
        // array (nnet.respRead), so it is changed in place, never replaced.
        this._queue = [1];
        this._out = [];            // this turn's commands, [name, count, arguments, ...], encoded and sent together
        this._flushQueued = false;
        this._sinceIdle = 0;       // commands since one came when none waited for a reply
        this._flushFn = () => { this._flushQueued = false; this._flush(); };
        this._rest = null;         // bytes of a reply not complete yet
        this._channels = new Map();  // channel -> Set of listeners
        this._patterns = new Map();
        this._retry = null;          // the timer of the next attempt to connect again, for the subscriptions
        this._attempts = 0;
        this._lost = false;        // a subscriber's connection was lost: the next one subscribes again
        this._subscribed = 0;        // channels and patterns: a command checks this, not the maps' sizes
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
            let opened = false, cause;
            const timeout = this._options.connectionTimeout ?? 10000;
            const timer = timeout > 0 ? setTimeout(() => sock.destroy(redisError('Connection timeout reached after ' + timeout + 'ms',
                'ERR_REDIS_CONNECTION_TIMEOUT')), timeout) : null;
            sock.setNoDelay(true);
            sock.on(useTls ? 'secureConnect' : 'connect', () => {
                if (!useTls) nnet.respRead(sock._id, this._queue);  // plain replies are settled in C++ as they are read
                // HELLO 3 (with AUTH) first, then the database; the program's commands follow.
                const hello = ['3'];
                if (t.password || t.username) hello.push('AUTH', t.username || 'default', t.password);
                // (Each goes ahead of the others: the last one here is the first sent.)
                const handshake = [];
                if (t.db) handshake.push(this._internal('SELECT', [String(t.db)]));
                handshake.push(this._internal('HELLO', hello));
                this._flush();
                Promise.all(handshake).then(() => {
                    if (timer) clearTimeout(timer);
                    opened = true;
                    this._state = 2;
                    this._connecting = null;
                    this._attempts = 0;
                    if (this._lost) this._resubscribe();
                    this._flush();  // what was asked while the handshake's replies came in
                    if (typeof this.onconnect === 'function') this.onconnect();
                    resolve();
                }, (e) => {
                    if (cause === undefined) cause = e;
                    sock.destroy();
                });
            });
            this._plain = !useTls;  // a plain TCP socket: reads and writes go around its stream
            if (useTls) sock.on('data', (chunk) => this._data(chunk));
            else sock._direct((chunk) => this._data(chunk), true);
            sock.on('error', (e) => { cause = e; });
            sock.on('close', () => {
                if (timer) clearTimeout(timer);
                const wasOpen = opened;
                this._sock = null;
                this._rest = null;
                // What kept a connection from starting: its own code for a timeout and for a refused password, and
                // the cause of the others in `cause`.
                const err = this._state === 3 || wasOpen ? closedError()
                    : cause !== undefined && cause.code === 'ERR_REDIS_CONNECTION_TIMEOUT' ? cause
                    : cause !== undefined && /^(?:WRONGPASS|NOAUTH|ERR AUTH|NOPERM)/.test(cause.message) ? redisError(cause.message, 'ERR_REDIS_AUTHENTICATION_FAILED')
                    : redisError('Max reconnection attempts reached', 'ERR_REDIS_CONNECTION_CLOSED');
                if (cause !== undefined && err !== cause) Object.defineProperty(err, 'cause', { value: cause, writable: true, configurable: true });
                if (this._state !== 3) this._state = 0;
                this._connecting = null;
                this._out = [];
                const waiting = this._queue.slice(this._queue[0]);
                this._queue.length = 1;
                this._queue[0] = 1;
                for (const q of waiting) fail(q.promise || q, err);
                if (!wasOpen) reject(err);
                else if (typeof this.onclose === 'function') this.onclose(err);
                if (this._channels.size > 0 && (wasOpen || this._lost)) this._reconnect();
            });
        });
        return this._connecting;
    }

    /// The connection of a subscriber was lost: another one is made, and its channels are subscribed again. (Patterns are
    /// not, as Bun.)
    _reconnect() {
        if (this._state === 3 || this._options.autoReconnect === false || this._retry !== null) return;
        if (this._attempts >= (this._options.maxRetries ?? 10)) return;
        this._lost = true;
        this._patterns.clear();
        this._subscribed = this._channels.size;
        this._retry = setTimeout(() => {
            this._retry = null;
            if (this._state === 0) this.connect().catch(() => {});
        }, Math.min(50 * 2 ** this._attempts++, 2000));
    }
    _resubscribe() {
        this._lost = false;
        const list = [...this._channels.keys()];
        if (list.length === 0) return;
        const promise = newPromise();
        promise.catch(() => {});
        // Ahead of what the program asked for while there was no connection.
        this._queue.splice(this._queue[0], 0, { promise, map: null, buffer: false, expect: list.length });
        this._out.unshift('SUBSCRIBE', list.length, ...list);
    }

    close() {
        if (this._state === 3) return;
        if (this._retry !== null) { clearTimeout(this._retry); this._retry = null; }
        const open = this._sock !== null;
        this._state = 3;
        this._channels.clear();
        this._patterns.clear();
        this._subscribed = 0;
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
        this._queue.splice(this._queue[0], 0, promise);
        this._out.unshift(name, args.length, ...args);
        return promise;
    }

    _send(name, args, map, buffer, method) {
        if (this._state === 3) return Promise.reject(closedError());
        if (this._subscribed !== 0 && !kSubscriberCommands.has(name))
            return Promise.reject(redisError('RedisClient.prototype.' + (method || name.toLowerCase()) + ' cannot be called while in subscriber mode.',
                'ERR_REDIS_INVALID_STATE'));
        try { checkArgs(args); } catch (e) { return Promise.reject(e); }
        const promise = newPromise();
        const queue = this._queue;
        const head = queue[0];
        const idle = head === queue.length;  // no command waits for a reply
        const entry = map === null && !buffer ? promise : { promise, map, buffer, expect: 0 };
        if (idle && head === 2) {
            queue[0] = 1;                    // one command at a time: its place is used again
            queue[1] = entry;
        } else {
            if (idle && head !== 1) {        // the places are used again
                queue.length = 1;
                queue[0] = 1;
            } else if (head > 4096 && head * 2 > queue.length) {
                queue.splice(1, head - 1);   // C++ settled these and moved the head on
                queue[0] = 1;
            }
            queue.push(entry);
        }
        // The command in the list of this turn's: its name, the number of its arguments, the arguments (no array of
        // them is kept until the write).
        const out = this._out, count = args.length;
        if (count === 1) out.push(name, 1, args[0]);
        else {
            out.push(name, count);
            for (let i = 0; i < count; i++) out.push(args[i]);
        }
        // Commands of one turn go in one write, at the end of the turn. A command that comes when none waits, as the
        // one before it did alone, is one of a row of single commands: it goes at once (no job is queued for it).
        if (!idle) {
            this._sinceIdle++;
        } else {
            const alone = this._sinceIdle === 1;
            this._sinceIdle = 1;
            if (alone && this._state === 2 && !this._flushQueued) {
                this._flush();
                return promise;
            }
        }
        this._schedule();
        return promise;
    }
    _schedule() {
        if (this._state === 2) {
            if (!this._flushQueued) {
                this._flushQueued = true;
                queueMicrotask(this._flushFn);
            }
            return;
        }
        if (this._state === 0) this.connect().catch(() => {});  // its failure rejects the waiting commands
    }
    _flush() {
        if (this._sock === null || this._out.length === 0) return;
        const out = this._out;
        const sock = this._sock;
        // A plain socket: encoded into the write in C++ (no byte array is made), and the list is used again.
        if (this._plain && sock._id !== null && !sock.destroyed) {
            nnet.respWrite(sock._id, out, sock._directDone);
            out.length = 0;
            return;
        }
        this._out = [];
        const bytes = proto.respEncode(out);
        sock.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
    }

    _data(chunk) {
        B = this._rest === null ? chunk : Buffer.concat([this._rest, chunk]);
        P = 0;
        const queue = this._queue;
        for (;;) {
            // The plain replies at once, in C++; the reply it stops at is read here.
            const r = proto.respParse(B, P, queue);
            if (r >= 0) { P = r; break; }
            P = -r - 1;
            const head = queue[0];
            const q = queue[head];
            const start = P;
            const v = read(q !== undefined && q.buffer === true);
            if (v === kIncomplete) { P = start; break; }
            if (v instanceof Push) { this._push(v.items); continue; }
            if (q === undefined) continue;
            queue[head] = undefined;
            queue[0] = head + 1;
            const promise = q.promise || q;
            if (v instanceof ServerError) fail(promise, v.toError());
            else if (q.map == null) settle(promise, v);
            else {
                let out;
                try { out = q.map(v); } catch (e) { fail(promise, e); continue; }
                settle(promise, out);
            }
        }
        const head = queue[0];
        if (head === queue.length) {
            queue.length = 1;
            queue[0] = 1;
        } else if (head > 4096 && head * 2 > queue.length) {
            queue.splice(1, head - 1);
            queue[0] = 1;
        }
        // While bytes of a reply wait here, C++ leaves the bytes it reads to this function.
        const rest = P < B.length ? Buffer.from(B.subarray(P)) : null;
        if ((rest === null) !== (this._rest === null) && this._plain && this._sock !== null && this._sock._id !== null)
            nnet.respHold(this._sock._id, rest !== null);
        this._rest = rest;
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
        const head = this._queue[0];
        const q = this._queue[head];
        if (q === undefined || !q.expect) return;
        if (--q.expect === 0) {
            this._queue[head] = undefined;
            this._queue[0] = head + 1;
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
        this._subscribed = this._channels.size + this._patterns.size;
        if (this._state === 3) return Promise.reject(closedError());
        const promise = newPromise();
        this._queue.push({ promise, map: null, buffer: false, expect: list.length });
        this._out.push(name, list.length, ...list);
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
        this._subscribed = this._channels.size + this._patterns.size;
        if (list.length === 0 || this._sock === null) return Promise.resolve();
        const promise = newPromise();
        this._queue.push({ promise, map: null, buffer: false, expect: list.length });
        this._out.push(name, list.length, ...list);
        this._schedule();
        return promise;
    }
    unsubscribe(channels, listener) { return this._unsubscription('UNSUBSCRIBE', this._channels, channels, listener); }
    punsubscribe(patterns, listener) { return this._unsubscription('PUNSUBSCRIBE', this._patterns, patterns, listener); }

    send(command, args, options) {
        return this._send(String(command).toUpperCase(), Array.isArray(args) ? args.slice() : [], null, wantsBuffer(options), 'send');
    }
    getBuffer(key) { return this._send('GET', [key], null, true, 'getBuffer'); }
    ping(message) { return this._send('PING', message === undefined ? [] : [message], null, false, 'ping'); }
}

// The commands Bun's RedisClient has as methods; those named here convert the reply.
const kMaps = { exists: toBool, sismember: toBool, hexists: toBool };
const kCommands = ('append bitcount blmove blmpop blpop brpop brpoplpush bzmpop bzpopmax bzpopmin copy decr decrby del dump ' +
    'exists expire expireat expiretime get getbit getdel getex getrange getset hdel hexists hexpire hexpireat hexpiretime hget ' +
    'hgetall hgetdel hgetex hincrby hincrbyfloat hkeys hlen hmget hmset hpersist hpexpire hpexpireat hpexpiretime hpttl ' +
    'hrandfield hscan hset hsetex hsetnx hstrlen httl hvals incr incrby incrbyfloat increx keys lindex linsert llen lmove lmpop lpop ' +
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
        value: { [method](...args) {
            // A last argument { buffer: true }: the strings of the reply as Buffers. DUMP's reply is bytes always.
            const buffer = args.length > 0 && wantsBuffer(args[args.length - 1]);
            if (buffer) args.pop();
            return this._send(name, args, map, buffer || method === 'dump', method);
        } }[method],
        writable: true,
        configurable: true,
    });
}

let defaultClient = null;
module.exports = {
    RedisClient,
    get redis() { return defaultClient || (defaultClient = new RedisClient()); },
};
