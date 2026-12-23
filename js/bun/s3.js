// Bun.s3, S3Client and S3File (match-bun.md T13-09c): an S3 client on fetch with AWS Signature Version 4, path-style
// URLs (virtual-hosted with virtualHostedStyle), for AWS, MinIO, R2 and the others. An S3File is a Blob whose bytes are
// read when asked for (ranges with slice); write sends one PUT, a writer a multipart upload when it outgrows a part.
'use strict';

const crypto = () => require('node/crypto');
const { Blob } = require('web/fetch_types');

function s3Error(code, message) {
    const e = new Error(message || code);
    Object.defineProperty(e, 'name', { value: 'S3Error', writable: true, configurable: true });
    e.code = code;
    return e;
}
const xmlTag = (xml, tag) => { const m = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>').exec(xml); return m ? unescapeXml(m[1]) : undefined; };
const xmlAll = (xml, tag) => { const out = []; const re = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g'); let m; while ((m = re.exec(xml))) out.push(m[1]); return out; };
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function failure(res, fallback) {
    const text = res.status === 204 ? '' : await res.text();
    const code = text ? xmlTag(text, 'Code') : undefined;
    if (code) return s3Error(code, xmlTag(text, 'Message'));
    const byStatus = { 403: 'AccessDenied', 404: fallback || 'NoSuchKey', 400: 'BadRequest' };
    return s3Error(byStatus[res.status] || 'UnknownError', 'S3 request failed with status ' + res.status);
}

// ---- options ----
function resolveOptions(options) {
    const env = process.env;
    const o = options || {};
    const region = o.region || env.S3_REGION || env.AWS_REGION || 'us-east-1';
    return {
        accessKeyId: o.accessKeyId || env.S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID || '',
        secretAccessKey: o.secretAccessKey || env.S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY || '',
        sessionToken: o.sessionToken || env.S3_SESSION_TOKEN || env.AWS_SESSION_TOKEN || '',
        bucket: o.bucket || env.S3_BUCKET || env.AWS_BUCKET || '',
        region,
        endpoint: (o.endpoint || env.S3_ENDPOINT || env.AWS_ENDPOINT || 'https://s3.' + region + '.amazonaws.com').replace(/\/+$/, ''),
        virtualHostedStyle: Boolean(o.virtualHostedStyle),
        acl: o.acl,
        partSize: o.partSize,
        queueSize: o.queueSize,
        type: o.type,
    };
}
const merge = (base, more) => (more ? { ...base, ...Object.fromEntries(Object.entries(resolveMore(more)).filter(([, v]) => v !== undefined)) } : base);
function resolveMore(o) {
    const out = {};
    for (const k of ['accessKeyId', 'secretAccessKey', 'sessionToken', 'bucket', 'region', 'endpoint', 'virtualHostedStyle', 'acl', 'partSize', 'queueSize', 'type'])
        if (o[k] !== undefined) out[k] = k === 'endpoint' ? String(o[k]).replace(/\/+$/, '') : o[k];
    return out;
}

// ---- Signature Version 4 ----
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encodeKey = (key) => key.split('/').map(rfc3986).join('/');
const sha256 = (data) => crypto().createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto().createHmac('sha256', key).update(data).digest();
function amzDate(now) { return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }
function signingKey(o, day) {
    return hmac(hmac(hmac(hmac('AWS4' + o.secretAccessKey, day), o.region), 's3'), 'aws4_request');
}
function canonicalQuery(params) {
    return [...params].map(([k, v]) => [rfc3986(k), rfc3986(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
        .map(([k, v]) => k + '=' + v).join('&');
}
/// The URL of a key (or of the bucket when key is empty), and its host.
function target(o, key, query) {
    const base = URL.parse(o.endpoint);
    if (base === null || base.host === '') throw s3Error('ERR_S3_INVALID_ENDPOINT', 'The endpoint is no URL with a host: ' + o.endpoint);
    let path;
    if (o.virtualHostedStyle) {
        base.hostname = o.bucket + '.' + base.hostname;
        path = '/' + encodeKey(key);
    } else {
        path = '/' + rfc3986(o.bucket) + (key ? '/' + encodeKey(key) : '/');
    }
    return { origin: base.origin, host: base.host, path, query: query || [] };
}
function sign(o, method, t, headers, payloadHash, now) {
    const date = amzDate(now), day = date.slice(0, 8);
    headers.host = t.host;
    headers['x-amz-date'] = date;
    headers['x-amz-content-sha256'] = payloadHash;
    if (o.sessionToken) headers['x-amz-security-token'] = o.sessionToken;
    const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonical = [method, t.path, canonicalQuery(t.query), names.map((n) => n + ':' + lower[n]).join('\n') + '\n',
        names.join(';'), payloadHash].join('\n');
    const scope = day + '/' + o.region + '/s3/aws4_request';
    const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');
    const signature = crypto().createHmac('sha256', signingKey(o, day)).update(toSign).digest('hex');
    headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + o.accessKeyId + '/' + scope + ', SignedHeaders=' + names.join(';') +
        ', Signature=' + signature;
    delete headers.host;  // fetch sets it
    return headers;
}
function presignUrl(o, key, options) {
    options = options || {};
    const method = (options.method || 'GET').toUpperCase();
    const expires = options.expiresIn !== undefined ? Number(options.expiresIn) : 86400;
    const now = new Date();
    const date = amzDate(now), day = date.slice(0, 8);
    const scope = day + '/' + o.region + '/s3/aws4_request';
    const query = [['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', o.accessKeyId + '/' + scope],
        ['X-Amz-Date', date], ['X-Amz-Expires', String(expires)], ['X-Amz-SignedHeaders', 'host']];
    if (o.sessionToken) query.push(['X-Amz-Security-Token', o.sessionToken]);
    if (options.acl || o.acl) query.push(['x-amz-acl', options.acl || o.acl]);
    const t = target(o, key, query);
    const canonical = [method, t.path, canonicalQuery(query), 'host:' + t.host + '\n', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');
    const signature = crypto().createHmac('sha256', signingKey(o, day)).update(toSign).digest('hex');
    return t.origin + t.path + '?' + canonicalQuery(query) + '&X-Amz-Signature=' + signature;
}

/// One signed request; the body is a Uint8Array, a string or null.
async function request(o, method, key, { query, body = null, headers = {}, okMissing = false } = {}) {
    if (!o.bucket) throw s3Error('ERR_S3_INVALID_PATH', 'No bucket given');
    const t = target(o, key, query);
    const bytes = body === null ? null : typeof body === 'string' ? Buffer.from(body) : body;
    sign(o, method, t, headers, bytes === null ? sha256('') : sha256(bytes), new Date());
    const qs = canonicalQuery(t.query);
    const res = await fetch(t.origin + t.path + (qs ? '?' + qs : ''), { method, headers, body: bytes, decompress: false });
    if (!res.ok && !(okMissing && res.status === 404)) throw await failure(res, key ? 'NoSuchKey' : 'NoSuchBucket');
    return res;
}

/// The bytes and the content type of what write was given.
async function payload(data, type) {
    if (typeof data === 'string') {
        const t = type || 'text/plain';
        return [Buffer.from(data), /charset=/i.test(t) ? t : t + ';charset=utf-8'];
    }
    if (data instanceof S3File) return [new Uint8Array(await data.arrayBuffer()), type || data.type];
    if (data instanceof Blob) return [new Uint8Array(await data.arrayBuffer()), type || data.type || 'application/octet-stream'];
    if (data instanceof Response || data instanceof Request) return [new Uint8Array(await data.arrayBuffer()), type || data.headers.get('content-type') || 'application/octet-stream'];
    if (data instanceof ArrayBuffer) return [new Uint8Array(data), type || 'application/octet-stream'];
    if (ArrayBuffer.isView(data)) return [new Uint8Array(data.buffer, data.byteOffset, data.byteLength), type || 'application/octet-stream'];
    if (data && typeof data.getReader === 'function') return [await Bun.readableStreamToBytes(data), type || 'application/octet-stream'];
    return payload(String(data), type);
}

async function writeKey(o, key, data, options) {
    const opts = merge(o, options);
    const [bytes, type] = await payload(data, options && options.type || o.type);
    const headers = { 'content-type': type };
    if (opts.acl) headers['x-amz-acl'] = opts.acl;
    await request(opts, 'PUT', key, { body: bytes, headers });
    return bytes.length;
}
async function statKey(o, key) {
    const res = await request(o, 'HEAD', key);
    return {
        size: Number(res.headers.get('content-length')),
        etag: res.headers.get('etag'),
        lastModified: new Date(res.headers.get('last-modified')),
        type: res.headers.get('content-type') || '',
    };
}
async function existsKey(o, key) {
    const res = await request(o, 'HEAD', key, { okMissing: true });
    return res.status !== 404;
}
async function deleteKey(o, key) {
    await request(o, 'DELETE', key);
    return true;
}
async function listKeys(o, input, options) {
    const opts = merge(o, options);
    input = input || {};
    const query = [['list-type', '2']];
    const add = (name, v) => { if (v !== undefined && v !== null) query.push([name, String(v)]); };
    add('prefix', input.prefix);
    add('continuation-token', input.continuationToken);
    add('delimiter', input.delimiter);
    add('max-keys', input.maxKeys);
    add('start-after', input.startAfter);
    add('encoding-type', input.encodingType);
    if (input.fetchOwner) add('fetch-owner', 'true');
    const xml = await (await request(opts, 'GET', '', { query })).text();
    const out = {};
    const name = xmlTag(xml, 'Name');
    if (name !== undefined) out.name = name;
    const prefix = xmlTag(xml, 'Prefix');
    if (prefix) out.prefix = prefix;
    const keyCount = xmlTag(xml, 'KeyCount');
    if (keyCount !== undefined) out.keyCount = Number(keyCount);
    const maxKeys = xmlTag(xml, 'MaxKeys');
    if (maxKeys !== undefined) out.maxKeys = Number(maxKeys);
    out.isTruncated = xmlTag(xml, 'IsTruncated') === 'true';
    const next = xmlTag(xml, 'NextContinuationToken');
    if (next) out.nextContinuationToken = next;
    const contents = xmlAll(xml, 'Contents');
    if (contents.length) {
        out.contents = contents.map((c) => {
            const item = { key: xmlTag(c, 'Key') };
            const etag = xmlTag(c, 'ETag');
            if (etag !== undefined) item.eTag = etag;
            const lm = xmlTag(c, 'LastModified');
            if (lm !== undefined) item.lastModified = lm;
            item.size = Number(xmlTag(c, 'Size'));
            const sc = xmlTag(c, 'StorageClass');
            if (sc !== undefined) item.storageClass = sc;
            return item;
        });
    }
    const prefixes = xmlAll(xml, 'CommonPrefixes');
    if (prefixes.length) out.commonPrefixes = prefixes.map((p) => ({ prefix: xmlTag(p, 'Prefix') }));
    return out;
}

// ---- S3File ----
class S3File extends Blob {
    constructor(options, key, start, end) {
        super([]);
        this._o = options;
        this._key = key;
        this._start = start;
        this._end = end;
    }
    get name() { return this._key; }
    get bucket() { return this._o.bucket; }
    get size() { return NaN; }  // as Bun: unknown until stat
    get type() { return this._o.type || require('bun/mime').mimeOf(this._key) || 'application/octet-stream'; }
    get lastModified() { return 0; }
    async _get() {
        const headers = {};
        if (this._start !== undefined) headers.range = 'bytes=' + this._start + '-' + (this._end !== undefined ? this._end - 1 : '');
        return request(this._o, 'GET', this._key, { headers });
    }
    async arrayBuffer() { return (await this._get()).arrayBuffer(); }
    async bytes() { return new Uint8Array(await this.arrayBuffer()); }
    async text() { return (await this._get()).text(); }
    async json() { return JSON.parse(await this.text()); }
    async formData() { return (await this._get()).formData(); }
    stream() {
        const self = this;
        let reader = null;
        return new ReadableStream({
            async pull(c) {
                if (reader === null) reader = (await self._get()).body.getReader();
                const { done, value } = await reader.read();
                if (done) c.close();
                else c.enqueue(value);
            },
            cancel() { if (reader) reader.cancel(); },
        });
    }
    slice(start = 0, end, type) {
        const base = this._start || 0;
        const s = base + Math.max(0, start);
        let e = end === undefined ? this._end : base + end;
        if (this._end !== undefined && e !== undefined) e = Math.min(e, this._end);
        const f = new S3File(type ? { ...this._o, type } : this._o, this._key, s, e);
        return f;
    }
    write(data, options) { return writeKey(this._o, this._key, data, options); }
    delete() { return deleteKey(this._o, this._key); }
    unlink() { return deleteKey(this._o, this._key); }
    exists() { return existsKey(this._o, this._key); }
    stat() { return statKey(this._o, this._key); }
    presign(options) { return presignUrl(merge(this._o, options), this._key, options); }
    writer(options) { return new S3Writer(merge(this._o, options), this._key, options); }
    get [Symbol.toStringTag]() { return 'S3File'; }
}

/// A multipart upload: parts of partSize (5 MiB at least) go up as they fill; a small total is one PUT at the end.
class S3Writer {
    constructor(o, key, options) {
        this._o = o;
        this._key = key;
        this._type = (options && options.type) || o.type || 'application/octet-stream';
        this._partSize = Math.max(5 * 1024 * 1024, Number((options && options.partSize) || o.partSize || 5 * 1024 * 1024));
        this._chunks = [];
        this._buffered = 0;
        this._uploadId = null;
        this._parts = [];
        this._pending = Promise.resolve();
        this._error = null;
    }
    write(chunk) {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk instanceof ArrayBuffer ? new Uint8Array(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
        this._chunks.push(bytes);
        this._buffered += bytes.length;
        if (this._buffered >= this._partSize) this._sendPart(false);
        return bytes.length;
    }
    _take(all) {
        const joined = Buffer.concat(this._chunks);
        const n = all ? joined.length : this._partSize;
        const part = joined.subarray(0, n);
        const rest = joined.subarray(n);
        this._chunks = rest.length ? [rest] : [];
        this._buffered = rest.length;
        return part;
    }
    _sendPart(last) {
        const part = this._take(last);
        const number = this._parts.length + 1;
        const slot = { number, etag: null };
        this._parts.push(slot);
        this._pending = this._pending.then(async () => {
            if (this._uploadId === null) {
                const xml = await (await request(this._o, 'POST', this._key, { query: [['uploads', '']], headers: { 'content-type': this._type } })).text();
                this._uploadId = xmlTag(xml, 'UploadId');
            }
            const res = await request(this._o, 'PUT', this._key, { query: [['partNumber', String(number)], ['uploadId', this._uploadId]], body: part });
            slot.etag = res.headers.get('etag');
        }).catch((e) => { this._error = e; });
    }
    flush() { return 0; }
    async end(chunk) {
        if (chunk !== undefined) this.write(chunk);
        if (this._parts.length === 0) {
            // Smaller than a part: one PUT.
            await request(this._o, 'PUT', this._key, { body: this._take(true), headers: { 'content-type': this._type } });
            return 0;
        }
        if (this._buffered > 0) this._sendPart(true);
        await this._pending;
        if (this._error) {
            if (this._uploadId) await request(this._o, 'DELETE', this._key, { query: [['uploadId', this._uploadId]] }).catch(() => {});
            throw this._error;
        }
        const body = '<CompleteMultipartUpload>' + this._parts.map((p) => '<Part><PartNumber>' + p.number + '</PartNumber><ETag>' +
            escapeXml(p.etag) + '</ETag></Part>').join('') + '</CompleteMultipartUpload>';
        const res = await request(this._o, 'POST', this._key, { query: [['uploadId', this._uploadId]], body, headers: { 'content-type': 'application/xml' } });
        const text = await res.text();
        if (xmlTag(text, 'Code')) throw s3Error(xmlTag(text, 'Code'), xmlTag(text, 'Message'));
        return 0;
    }
}

// ---- S3Client ----
class S3Client {
    constructor(options) { this._o = resolveOptions(options); }
    file(key, options) { return new S3File(merge(this._o, options), String(key)); }
    write(key, data, options) { return writeKey(this._o, String(key), data, options); }
    delete(key, options) { return deleteKey(merge(this._o, options), String(key)); }
    unlink(key, options) { return deleteKey(merge(this._o, options), String(key)); }
    exists(key, options) { return existsKey(merge(this._o, options), String(key)); }
    async size(key, options) { return (await statKey(merge(this._o, options), String(key))).size; }
    stat(key, options) { return statKey(merge(this._o, options), String(key)); }
    list(input, options) { return listKeys(this._o, input, options); }
    presign(key, options) { return presignUrl(merge(this._o, options), String(key), options); }
}
for (const name of ['file', 'write', 'delete', 'unlink', 'exists', 'size', 'stat', 'presign'])
    S3Client[name] = (key, ...rest) => {
        const options = name === 'write' ? rest[1] : rest[0];
        return new S3Client(options)[name](key, ...rest);
    };
S3Client.list = (input, options) => new S3Client(options).list(input);

let defaultClient = null;
/// Bun.file("s3://bucket/key"): the default client's credentials, the bucket of the URL.
function fileOfUrl(url, options) {
    const u = new URL(url);
    return new S3File(merge(resolveOptions(options), { bucket: u.hostname }), decodeURIComponent(u.pathname.slice(1)));
}
module.exports = {
    S3Client, S3File, fileOfUrl,
    get s3() { return defaultClient || (defaultClient = new S3Client()); },
};
