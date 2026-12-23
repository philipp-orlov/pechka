// node:dns (match-bun.md T5-10): lookup and lookupService on the system's resolver (getaddrinfo, getnameinfo), the
// resolve family on its DNS servers (res_query), Resolver, and the promises API. All on the runtime's pool.
'use strict';

const nd = native.dns;
const net = () => require('node/net');

const codes = {
    NODATA: 'ENODATA', FORMERR: 'EFORMERR', SERVFAIL: 'ESERVFAIL', NOTFOUND: 'ENOTFOUND', NOTIMP: 'ENOTIMP',
    REFUSED: 'EREFUSED', BADQUERY: 'EBADQUERY', BADNAME: 'EBADNAME', BADFAMILY: 'EBADFAMILY', BADRESP: 'EBADRESP',
    CONNREFUSED: 'ECONNREFUSED', TIMEOUT: 'ETIMEOUT', EOF: 'EOF', FILE: 'EFILE', NOMEM: 'ENOMEM', DESTRUCTION: 'EDESTRUCTION',
    BADSTR: 'EBADSTR', BADFLAGS: 'EBADFLAGS', NONAME: 'ENONAME', BADHINTS: 'EBADHINTS', NOTINITIALIZED: 'ENOTINITIALIZED',
    LOADIPHLPAPI: 'ELOADIPHLPAPI', ADDRGETNETWORKPARAMS: 'EADDRGETNETWORKPARAMS', CANCELLED: 'ECANCELLED',
};
const kErrno = { ENOTFOUND: -3008, EAI_AGAIN: -3001 };
let defaultOrder = internal.dnsOrder || 'verbatim';

function dnsError(code, syscall, hostname) {
    // As Bun words it: getaddrinfo's message has no host name, a query's has.
    const e = new Error(`${syscall} ${code}${hostname && syscall !== 'getaddrinfo' ? ' ' + hostname : ''}`);
    e.errno = kErrno[code] !== undefined ? kErrno[code] : undefined;
    e.code = code;
    e.syscall = syscall;
    if (hostname) e.hostname = hostname;
    return e;
}

function familyOf(options) {
    if (typeof options === 'number') return options;
    if (!options) return 0;
    const f = options.family;
    return f === 'IPv4' ? 4 : f === 'IPv6' ? 6 : Number(f) || 0;
}

function lookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (typeof callback !== 'function') throw new TypeError('The "callback" argument must be of type function');
    if (hostname !== undefined && hostname !== null && typeof hostname !== 'string') {
        const e = new TypeError(`The "hostname" argument must be of type string. Received ${typeof hostname}`);
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    const family = familyOf(options);
    const all = Boolean(options && options.all);
    const order = (options && (options.order || (options.verbatim === false ? 'ipv4first' : undefined))) || defaultOrder;
    if (!hostname) {
        process.nextTick(() => (all ? callback(null, []) : callback(null, null, family === 6 ? 6 : 4)));
        return {};
    }
    const ip = net().isIP(hostname);
    if (ip) {
        process.nextTick(() => (all ? callback(null, [{ address: hostname, family: ip }]) : callback(null, hostname, ip)));
        return {};
    }
    nd.lookup(hostname, family, (err, list) => {
        if (err) return callback(dnsError(err, 'getaddrinfo', hostname));
        let out = list.map(([address, f]) => ({ address, family: f }));
        if (order === 'ipv4first') out = out.filter((a) => a.family === 4).concat(out.filter((a) => a.family === 6));
        else if (order === 'ipv6first') out = out.filter((a) => a.family === 6).concat(out.filter((a) => a.family === 4));
        if (all) return callback(null, out);
        if (!out.length) return callback(dnsError('ENOTFOUND', 'getaddrinfo', hostname));
        callback(null, out[0].address, out[0].family);
    });
    return {};
}

function lookupService(address, port, callback) {
    if (!net().isIP(address)) {
        const e = new TypeError(`The "address" argument must be a valid IP address. Received '${address}'`);
        e.code = 'ERR_INVALID_ARG_VALUE';
        throw e;
    }
    nd.lookupService(address, Number(port), (err, host, service) => {
        if (err) return callback(dnsError(err, 'getnameinfo', address));
        callback(null, host, service);
    });
}

// ---- resolve: records in node's shapes ----
const shapes = {
    A: (s) => s[0], AAAA: (s) => s[0], CNAME: (s) => s[0], NS: (s) => s[0], PTR: (s) => s[0],
    MX: (s, n) => ({ exchange: s[0], priority: n[0], type: 'MX' }),
    TXT: (s) => s,
    SRV: (s, n) => ({ name: s[0], port: n[2], priority: n[0], weight: n[1], type: 'SRV' }),
    SOA: (s, n) => ({ nsname: s[0], hostmaster: s[1], serial: n[0], refresh: n[1], retry: n[2], expire: n[3], minttl: n[4] }),
    CAA: (s, n) => ({ critical: n[0], type: 'CAA', [s[0]]: s[1] }),
    NAPTR: (s, n) => ({ flags: s[0], service: s[1], regexp: s[2], replacement: s[3], order: n[0], preference: n[1] }),
};
const syscallOf = { A: 'queryA', AAAA: 'queryAaaa', CNAME: 'queryCname', NS: 'queryNs', PTR: 'queryPtr', MX: 'queryMx', TXT: 'queryTxt', SRV: 'querySrv', SOA: 'querySoa', CAA: 'queryCaa', NAPTR: 'queryNaptr' };

function query(name, type, callback, options) {
    if (typeof name !== 'string') throw new TypeError('The "name" argument must be of type string');
    if (!shapes[type]) {
        const e = new TypeError(`The argument 'rrtype' is invalid. Received '${type}'`);
        e.code = 'ERR_INVALID_ARG_VALUE';
        throw e;
    }
    nd.query(name, type, (err, records) => {
        if (err) return callback(dnsError(err, syscallOf[type], name));
        let out = records.map(([s, n]) => shapes[type](s, n));
        if (type === 'SOA') out = out[0];
        if ((type === 'A' || type === 'AAAA') && options && options.ttl) out = out.map((address) => ({ address, ttl: 0 }));
        callback(null, out);
    });
}

function resolverMethods(target) {
    target.resolve = (hostname, rrtype, callback) => {
        if (typeof rrtype === 'function') { callback = rrtype; rrtype = 'A'; }
        if (rrtype === 'ANY') return target.resolveAny(hostname, callback);
        query(hostname, rrtype, callback);
    };
    for (const type of Object.keys(shapes)) {
        const name = 'resolve' + type[0] + type.slice(1).toLowerCase();
        target[type === 'AAAA' ? 'resolve6' : type === 'A' ? 'resolve4' : name] = (hostname, options, callback) => {
            if (typeof options === 'function') { callback = options; options = undefined; }
            query(hostname, type, callback, options);
        };
    }
    target.resolveAny = (hostname, callback) => {
        const types = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA'];
        const out = [];
        let left = types.length, any = false;
        for (const type of types) {
            query(hostname, type, (err, records) => {
                if (!err) {
                    any = true;
                    for (const r of type === 'SOA' ? [records] : records) out.push(typeof r === 'string' ? { address: r, type, ...(type === 'A' || type === 'AAAA' ? { ttl: 0 } : {}) } : Array.isArray(r) ? { entries: r, type } : { ...r, type });
                }
                if (--left === 0) callback(any ? null : dnsError('ENODATA', 'queryAny', hostname), any ? out : undefined);
            });
        }
    };
    target.reverse = (ip, callback) => {
        const family = net().isIP(ip);
        if (!family) {
            const e = new Error(`getHostByAddr EINVAL ${ip}`);
            e.code = 'EINVAL';
            throw e;
        }
        let name;
        if (family === 4) name = ip.split('.').reverse().join('.') + '.in-addr.arpa';
        else {
            const parts = ip.split('::');
            const head = parts[0] ? parts[0].split(':') : [], tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
            const groups = head.concat(Array(8 - head.length - tail.length).fill('0'), tail).map((g) => g.padStart(4, '0'));
            name = groups.join('').split('').reverse().join('.') + '.ip6.arpa';
        }
        query(name, 'PTR', (err, names) => (err ? callback(Object.assign(err, { syscall: 'getHostByAddr', hostname: ip })) : callback(null, names)));
    };
    return target;
}

function readServers() {
    if (nd.servers) return nd.servers();
    try {
        return require('node/fs').readFileSync('/etc/resolv.conf', 'utf8').split('\n')
            .map((l) => /^\s*nameserver\s+(\S+)/.exec(l)).filter(Boolean).map((m) => m[1]);
    } catch { return []; }
}
let servers = null;

class Resolver {
    constructor(options) {
        this._servers = null;
        this._options = options || {};
    }
    getServers() { return this._servers || getServers(); }
    setServers(list) { this._servers = list.slice(); }
    setLocalAddress() {}
    cancel() {}
}

resolverMethods(Resolver.prototype);

function getServers() { return servers || (servers = readServers()); }
function setServers(list) { servers = list.slice(); }
function setDefaultResultOrder(order) {
    if (!['ipv4first', 'ipv6first', 'verbatim'].includes(order)) {
        const e = new TypeError(`The argument 'dnsOrder' must be one of: 'verbatim', 'ipv4first', 'ipv6first'. Received '${order}'`);
        e.code = 'ERR_INVALID_ARG_VALUE';
        throw e;
    }
    defaultOrder = order;
}
const getDefaultResultOrder = () => defaultOrder;

const dns = {
    lookup, lookupService, Resolver, getServers, setServers, setDefaultResultOrder, getDefaultResultOrder,
    ADDRCONFIG: 1024, V4MAPPED: 2048, ALL: 256, ...codes,
};
resolverMethods(dns);

// ---- promises ----
const p = (fn) => (...args) => new Promise((resolve, reject) => fn(...args, (err, ...rest) => (err ? reject(err) : resolve(rest.length > 1 ? rest : rest[0]))));
const promises = {
    lookup: (hostname, options) => new Promise((resolve, reject) => lookup(hostname, options || {}, (err, address, family) => {
        if (err) reject(err);
        else resolve(Array.isArray(address) ? address : { address, family });
    })),
    lookupService: (address, port) => new Promise((resolve, reject) => lookupService(address, port, (err, hostname, service) => (err ? reject(err) : resolve({ hostname, service })))),
    getServers, setServers, setDefaultResultOrder, getDefaultResultOrder, ...codes,
};
for (const k of Object.keys(dns)) if (/^(resolve|reverse)/.test(k)) promises[k] = p(dns[k]);
promises.Resolver = class Resolver2 extends Resolver {};
for (const k of Object.keys(Resolver.prototype)) promises.Resolver.prototype[k] = p(Resolver.prototype[k]);
dns.promises = promises;

module.exports = dns;
