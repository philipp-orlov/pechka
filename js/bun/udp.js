// Bun.udpSocket (match-bun.md T13-09): a bound UDP socket with Bun's callbacks (data, drain, error), send and
// sendMany, an optional connected peer; on native.udp (libnet's UdpSocket).
'use strict';

const nu = native.udp;

async function udpSocket(options = {}) {
    const hostname = options.hostname || '0.0.0.0';
    const family = hostname.includes(':') ? 6 : 4;
    const handlers = options.socket || {};
    const binaryType = options.binaryType || 'buffer';
    let socket;
    const id = nu.open(family, false, false, (bytes, address, port) => {
        if (typeof handlers.data !== 'function') return;
        let data = bytes;
        if (binaryType === 'buffer') data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        else if (binaryType === 'arraybuffer') data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        handlers.data(socket, data, port, address);
    });
    if (id < 0) throw Object.assign(new Error('Failed to open a UDP socket'), { code: native.fs.errname(id)[0] });
    const fail = (rc, syscall) => {
        nu.close(id);
        const [code] = native.fs.errname(rc);
        const e = new Error(`${syscall} ${code}`);
        e.code = code;
        e.errno = rc;
        e.syscall = syscall;
        throw e;
    };
    const ip = hostname === 'localhost' ? '127.0.0.1' : hostname;
    let rc = nu.bind(id, ip === '0.0.0.0' || ip === '::' ? '' : ip, Number(options.port) || 0);
    if (rc < 0) fail(rc, 'bind');
    let remote = null;
    if (options.connect) {
        rc = nu.connect(id, options.connect.hostname === 'localhost' ? '127.0.0.1' : options.connect.hostname, Number(options.connect.port));
        if (rc < 0) fail(rc, 'connect');
        const r = nu.remote(id);
        remote = { address: r[0], family: r[2] === 6 ? 'IPv6' : 'IPv4', port: r[1] };
    }
    let closed = false;
    const bytesOf = (data) => (typeof data === 'string' ? data : data instanceof ArrayBuffer ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    const local = nu.address(id);
    socket = {
        get hostname() { return hostname; },
        get port() { return local[1]; },
        get address() { return { address: local[0], family: local[2] === 6 ? 'IPv6' : 'IPv4', port: local[1] }; },
        get remoteAddress() { return remote; },
        get binaryType() { return binaryType; },
        get closed() { return closed; },
        send(data, port, address) {
            if (closed) throw new Error('Socket is closed');
            const r = remote ? nu.send(id, bytesOf(data), null, 0) : nu.send(id, bytesOf(data), address === 'localhost' ? '127.0.0.1' : String(address), Number(port));
            if (r < 0) {
                if (typeof handlers.error === 'function') handlers.error(socket, Object.assign(new Error(native.fs.errname(r)[0]), { code: native.fs.errname(r)[0] }));
                return false;
            }
            return true;
        },
        sendMany(list) {
            let sent = 0;
            const step = remote ? 1 : 3;
            for (let i = 0; i + step - 1 < list.length; i += step) {
                if (!(remote ? this.send(list[i]) : this.send(list[i], list[i + 1], list[i + 2]))) break;
                sent++;
            }
            return sent;
        },
        ref() { nu.ref(id, true); },
        unref() { nu.ref(id, false); },
        close() {
            if (closed) return;
            closed = true;
            nu.close(id);
        },
        reload(next) { if (next && next.socket) Object.assign(handlers, next.socket); },
    };
    return socket;
}

module.exports = { udpSocket };
