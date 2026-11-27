// node:net: the address helpers now; TCP sockets and servers come with match-bun.md T5-10 (libnet), and throw.
'use strict';

const EventEmitter = require('node/events');
const v4Seg = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])';
const v4Str = `(?:${v4Seg}\\.){3}${v4Seg}`;
const IPv4Reg = new RegExp(`^${v4Str}$`);
const v6Seg = '(?:[0-9a-fA-F]{1,4})';
const IPv6Reg = new RegExp('^(?:' +
    `(?:${v6Seg}:){7}(?:${v6Seg}|:)|` +
    `(?:${v6Seg}:){6}(?:${v4Str}|:${v6Seg}|:)|` +
    `(?:${v6Seg}:){5}(?::${v4Str}|(?::${v6Seg}){1,2}|:)|` +
    `(?:${v6Seg}:){4}(?:(?::${v6Seg}){0,1}:${v4Str}|(?::${v6Seg}){1,3}|:)|` +
    `(?:${v6Seg}:){3}(?:(?::${v6Seg}){0,2}:${v4Str}|(?::${v6Seg}){1,4}|:)|` +
    `(?:${v6Seg}:){2}(?:(?::${v6Seg}){0,3}:${v4Str}|(?::${v6Seg}){1,5}|:)|` +
    `(?:${v6Seg}:){1}(?:(?::${v6Seg}){0,4}:${v4Str}|(?::${v6Seg}){1,6}|:)|` +
    `(?::(?:(?::${v6Seg}){0,5}:${v4Str}|(?::${v6Seg}){1,7}|:))` +
    ')(?:%[0-9a-zA-Z-.:]{1,})?$');

const isIPv4 = (s) => IPv4Reg.test(String(s));
const isIPv6 = (s) => IPv6Reg.test(String(s));
const isIP = (s) => (isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0);

function unavailable(what) { return require('internal/errors').notImplemented(`net.${what}`); }

class Socket extends EventEmitter {
    constructor() { super(); this.readable = false; this.writable = false; }
    connect() { throw unavailable('Socket.connect'); }
    setNoDelay() { return this; }
    setKeepAlive() { return this; }
    setTimeout() { return this; }
    ref() { return this; }
    unref() { return this; }
    destroy() { return this; }
    end() { return this; }
}
class Server extends EventEmitter {
    listen() { throw unavailable('Server.listen'); }
    close(cb) { if (cb) process.nextTick(cb); return this; }
    address() { return null; }
}
class SocketAddress {
    constructor(options = {}) {
        this.address = options.address || (options.family === 'ipv6' ? '::' : '127.0.0.1');
        this.port = options.port || 0;
        this.family = options.family || (isIPv6(this.address) ? 'ipv6' : 'ipv4');
        this.flowlabel = options.flowlabel || 0;
    }
}
class BlockList {
    constructor() { this._rules = []; }
    addAddress(address) { this._rules.push((a) => a === address); }
    addRange(start, end) { this._rules.push((a) => a >= start && a <= end); }
    addSubnet() {}
    check(address) { return this._rules.some((r) => r(address)); }
    get rules() { return []; }
}

module.exports = {
    isIP, isIPv4, isIPv6, Socket, Stream: Socket, Server, SocketAddress, BlockList,
    createServer() { return new Server(); },
    connect() { throw unavailable('connect'); },
    createConnection() { throw unavailable('createConnection'); },
    getDefaultAutoSelectFamily: () => true, setDefaultAutoSelectFamily() {},
    getDefaultAutoSelectFamilyAttemptTimeout: () => 250, setDefaultAutoSelectFamilyAttemptTimeout() {},
};
