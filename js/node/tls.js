// node:tls: TLS client sockets on libhttp's TLS client (natives_net.cpp startTls): tls.connect to a host, or over a
// socket that spoke plain TCP first (STARTTLS, as pg and SMTP do); the system's roots, `ca` and client certificates
// not read yet. tls.createServer: libhttp's TLS server on each accepted connection (PEM key and certificate).
'use strict';

const net = require('node/net');
const nnet = native.net;

function tlsError(message) {
    const reason = message.replace(/^certificate verify failed: /, '');
    const e = new Error(reason);
    e.code = /self.signed certificate$/.test(reason) ? 'DEPTH_ZERO_SELF_SIGNED_CERT'
        : /self.signed certificate in certificate chain/.test(reason) ? 'SELF_SIGNED_CERT_IN_CHAIN'
        : /unable to get local issuer/.test(reason) ? 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
        : /hostname mismatch|IP address mismatch/.test(reason) ? 'ERR_TLS_CERT_ALTNAME_INVALID'
        : /has expired/.test(reason) ? 'CERT_HAS_EXPIRED' : 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
    return e;
}

class TLSSocket extends net.Socket {
    constructor(socket, options = {}) {
        super(options);
        this.encrypted = true;
        this.authorized = false;
        this.authorizationError = null;
        this.alpnProtocol = false;
        this._servername = options.servername;
        this._insecure = options.rejectUnauthorized === false || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0';
        if (socket && socket._id !== null && socket._id !== undefined) {
            // Over a connected socket: its native socket is this one's from now on.
            const id = socket._id;
            socket._id = null;
            socket._handedOver = true;
            this._takeOver(id, socket);
        }
    }
    _takeOver(id, plain) {
        this.remoteAddress = plain.remoteAddress;
        this.remotePort = plain.remotePort;
        this.remoteFamily = plain.remoteFamily;
        this._startTls(id);
    }
    _startTls(id) {
        const r = nnet.startTls(id, this._servername || this._host || 'localhost', this._insecure);
        if (r !== true) {
            process.nextTick(() => this.destroy(Object.assign(new Error(String(r)), { code: 'ERR_TLS_INIT' })));
            return;
        }
        this.authorized = !this._insecure;
        net.Socket.prototype._attach.call(this, id);
        process.nextTick(() => { if (!this.destroyed) this.emit('secureConnect'); });
    }
    _attach(id) { this._startTls(id); }
    _onData(data) {
        if (typeof data === 'string') {
            this.authorized = false;
            this.authorizationError = data;
            this.destroy(tlsError(data));
            return;
        }
        super._onData(data);
    }
    connect(...args) {
        const options = args[0] && typeof args[0] === 'object' ? args[0] : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
        this._host = options.host;
        return super.connect(...args);
    }
    getPeerCertificate() { return {}; }
    getCertificate() { return {}; }
    getProtocol() { return 'TLSv1.3'; }
    getCipher() { return null; }
    getSession() { return undefined; }
    isSessionReused() { return false; }
    setServername(name) { this._servername = name; }
}

const pem = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? v.map(pem).join('\n') : typeof v === 'string' ? v : Buffer.from(v).toString('utf8'));
/// tls.createServer: a net.Server whose connections speak TLS as its server ('secureConnection' gives each).
class TLSServer extends net.Server {
    constructor(options, listener) {
        if (typeof options === 'function') { listener = options; options = {}; }
        super(Object.assign({}, options));
        options = options || {};
        if (options.pfx) throw require('internal/errors').notImplemented('tls.createServer with pfx');
        this._tlsOptions = { cert: pem(options.cert), key: pem(options.key), passphrase: options.passphrase === undefined ? '' : String(options.passphrase) };
        if (listener) this.on('secureConnection', listener);
    }
    _makeSocket(socketId) {
        const s = new TLSSocket(undefined, {});
        net.Socket.prototype._attach.call(s, socketId);
        return s;
    }
}

function connect(...args) {
    let options = {}, cb;
    if (typeof args[args.length - 1] === 'function') cb = args.pop();
    if (args[0] && typeof args[0] === 'object') options = Object.assign({}, args[0]);
    else { options.port = args[0]; if (typeof args[1] === 'string') options.host = args[1]; if (args[2] && typeof args[2] === 'object') Object.assign(options, args[2]); }
    if (options.ca || options.cert || options.key || options.pfx) {
        // Not read yet: the system's roots verify the server; a client certificate is not sent.
    }
    const socket = new TLSSocket(options.socket, { servername: options.servername || options.host, rejectUnauthorized: options.rejectUnauthorized });
    if (cb) socket.once('secureConnect', cb);
    if (!options.socket) socket.connect({ port: options.port, host: options.host || 'localhost', timeout: options.timeout });
    return socket;
}

function checkServerIdentity(hostname, cert) {
    const names = [];
    if (cert && cert.subjectaltname) for (const part of String(cert.subjectaltname).split(/,\s*/)) if (part.startsWith('DNS:')) names.push(part.slice(4));
    if (cert && cert.subject && cert.subject.CN) names.push(cert.subject.CN);
    const host = String(hostname).toLowerCase();
    const ok = names.some((n) => {
        n = n.toLowerCase();
        if (n.startsWith('*.')) return host.endsWith(n.slice(1)) && host.split('.').length === n.split('.').length;
        return n === host;
    });
    if (ok) return undefined;
    const e = new Error(`Hostname/IP does not match certificate's altnames: Host: ${hostname}. is not in the cert's altnames: ${cert && cert.subjectaltname}`);
    e.code = 'ERR_TLS_CERT_ALTNAME_INVALID';
    e.reason = 'Host not in the certificate';
    e.host = hostname;
    e.cert = cert;
    return e;
}

module.exports = {
    TLSSocket,
    Server: TLSServer,
    SecureContext: class SecureContext {},
    connect,
    createServer: (options, listener) => new TLSServer(options, listener),
    createSecureContext: (options) => ({ context: {}, options }),
    checkServerIdentity,
    getCiphers: () => ['tls_aes_256_gcm_sha384', 'tls_chacha20_poly1305_sha256', 'tls_aes_128_gcm_sha256'],
    rootCertificates: Object.freeze([]),
    /// Node's old helper: "CN=a\nO=b" as an object.
    parseCertString(s) { return require('node/querystring').parse(s, '\n', '='); },
    /// The protocols of ALPN in the form of the wire (a length byte before each name), put into `out.ALPNProtocols`.
    convertALPNProtocols(protocols, out) {
        if (Array.isArray(protocols)) {
            out.ALPNProtocols = Buffer.concat(protocols.map((p) => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])));
        } else if (ArrayBuffer.isView(protocols)) {
            out.ALPNProtocols = Buffer.from(protocols.buffer, protocols.byteOffset, protocols.byteLength);
        }
    },
    /// The certificates of the authorities, in PEM. pechka has none of its own: "default" is the system's store.
    getCACertificates(type = 'default') {
        if (!['default', 'system', 'bundled', 'extra'].includes(type)) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('type', type);
        const fs = require('node/fs');
        const read = (file) => {
            let text;
            try { text = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
            return text.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) || [];
        };
        if (type === 'bundled') return [];
        if (type === 'extra') return process.env.NODE_EXTRA_CA_CERTS ? read(process.env.NODE_EXTRA_CA_CERTS) || [] : [];
        for (const file of [process.env.SSL_CERT_FILE, '/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/cert.pem']) {
            const found = file && read(file);
            if (found) return found;
        }
        return [];
    },
    DEFAULT_ECDH_CURVE: 'auto',
    DEFAULT_MIN_VERSION: 'TLSv1.2',
    DEFAULT_MAX_VERSION: 'TLSv1.3',
    DEFAULT_CIPHERS: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256',
    CLIENT_RENEG_LIMIT: 3,
    CLIENT_RENEG_WINDOW: 600,
};
