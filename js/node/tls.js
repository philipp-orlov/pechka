// node:tls: TLS sockets on libhttp's TLS (natives_net.cpp startTls): tls.connect to a host, or over a socket that spoke
// plain TCP first (STARTTLS, as pg and SMTP do), and tls.createServer. The native side checks the certificate's chain; the
// name, and what a refused certificate means, are decided here. Not there: ALPNCallback, pre-shared keys, OCSP.
'use strict';

const net = require('node/net');
const { makeError, codes, describe } = require('internal/errors');
const tlsOptions = require('internal/tls_options');
const { kVerify } = tlsOptions;
const nnet = native.net;
const kTls = Symbol('tls');
const kSettings = Symbol('settings');
const kNothing = new Uint8Array(0);

/// A failure from the native side: "CODE\nmessage".
function tlsError(text) {
    const at = text.indexOf('\n');
    const e = new Error(text.slice(at + 1));
    e.code = text.slice(0, at);
    return e;
}
function disconnected() {
    return Object.assign(new Error('Client network socket disconnected before secure TLS connection was established'), { code: 'ECONNRESET' });
}

/// The certificates of a peer (DER, the leaf first) as node's object; `chain`: each with its issuer.
function certificateObject(list, chain) {
    const { X509Certificate } = require('node/crypto');
    const objects = (chain ? list : list.slice(0, 1)).map((der) => new X509Certificate(der).toLegacyObject());
    if (chain) {
        const text = (name) => JSON.stringify(name);
        objects.forEach((o, i) => {
            if (objects[i + 1] !== undefined) o.issuerCertificate = objects[i + 1];
            else if (text(o.subject) === text(o.issuer)) o.issuerCertificate = o;  // a root is its own issuer
        });
    }
    return objects[0];
}

class TLSSocket extends net.Socket {
    constructor(socket, options = {}) {
        super(options);
        if (options.session !== undefined && options.session !== null && typeof options.session !== 'string' && !ArrayBuffer.isView(options.session))
            throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Session must be a buffer');
        const context = options.secureContext || (options.isServer || options[kSettings] ? undefined : createSecureContext(options));
        const settings = options[kSettings] || (context ? settingsOf(context) : tlsOptions.nodeSettings(options));
        this.encrypted = true;
        this.authorized = false;
        this.authorizationError = null;
        this.alpnProtocol = null;
        this.servername = null;
        this.secureConnecting = true;
        this[kTls] = {
            server: options.isServer === true, settings, info: null, secured: false, waiting: [],
            session: options.session ? Buffer.from(options.session, 'latin1') : undefined, name: options.servername, protocols: tlsOptions.protocolsOf(options.ALPNProtocols),
            reject: options.rejectUnauthorized !== false && (options.rejectUnauthorized === true || process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'),
            requestCert: options.requestCert === true, check: options.checkServerIdentity || exports_.checkServerIdentity,
        };
        if (socket) {
            // Over a connected socket: its native socket is this one's from now on.
            if (socket._id !== null && socket._id !== undefined) this._takeOver(socket);
            else if (socket.connecting) {
                this.connecting = true;
                socket.once('connect', () => { if (!this.destroyed) this._takeOver(socket); });
                socket.once('error', (e) => this.destroy(e));
            }
        }
    }
    _takeOver(plain) {
        const id = plain._id;
        plain._id = null;
        plain._handedOver = true;
        this.connecting = false;
        this.remoteAddress = plain.remoteAddress;
        this.remotePort = plain.remotePort;
        this.remoteFamily = plain.remoteFamily;
        this._attach(id);
    }
    /// The settings for the native side, with what the check of the certificate needs.
    _nativeSettings() {
        const t = this[kTls];
        const s = { ...t.settings, protocols: t.protocols };
        if (t.server) s.verify = !t.requestCert ? kVerify.none : t.reject ? kVerify.require : kVerify.report;
        else {
            tlsOptions.clientSettings(s);
            // (Windows checks inside the handshake: there `none` is what lets a refused certificate pass.)
            s.verify = process.platform === 'win32' && !t.reject ? kVerify.none : kVerify.report;
        }
        return s;
    }
    _attach(id) {
        const t = this[kTls];
        if (t.accepted === undefined) {
            const r = nnet.startTls(id, t.name || this._host || 'localhost', this._nativeSettings(), t.server,
                (bytes) => { t.session = Buffer.from(bytes); this.emit('session', t.session); }, t.session);
            if (r !== true) {
                this._id = id;
                process.nextTick(() => this.destroy(tlsOptions.opensslError(String(r))));
                return;
            }
        }
        super._attach(id);
        // (A write of nothing is done when the handshake is.)
        const done = (err) => { if (!err && !this.destroyed) this._secured(); };
        const result = nnet.write(id, kNothing, done);
        if (typeof result === 'number') done(result);
    }
    /// The handshake is done: the peer's certificate is judged, then what waited goes on.
    _secured() {
        const t = this[kTls];
        const info = t.info = nnet.tlsInfo(this._id);
        this.alpnProtocol = info.protocol || false;
        this.servername = t.server ? info.serverName || false : t.name || this._host || info.serverName || null;
        if (!t.server || t.requestCert) {
            let error = null;
            if (info.verifyCode !== '') error = Object.assign(new Error(info.verifyReason), { code: info.verifyCode });
            else if (!t.server && !info.nameChecked) {
                try { error = t.check(t.name || this._host || 'localhost', this.getPeerCertificate(true)) || null; } catch (e) { error = e; }
            }
            this.authorized = error === null;
            if (error !== null) {
                this.authorizationError = error.code || error.message;
                t.error = error;
                if (t.reject) { this.destroy(error); return; }
            }
        }
        t.secured = true;
        this.secureConnecting = false;
        if (!t.server) this.emit('secureConnect');
        this.emit('secure');
        for (const go of t.waiting.splice(0)) go();
    }
    _onData(data) {
        if (typeof data === 'string') { this.destroy(tlsError(data)); return; }
        if (!this[kTls].secured && (data === null || typeof data === 'number')) { this.destroy(disconnected()); return; }
        super._onData(data);
    }
    // Nothing goes to a peer that is not judged yet.
    _write(chunk, encoding, cb) {
        if (this[kTls].secured) super._write(chunk, encoding, cb);
        else this[kTls].waiting.push(() => super._write(chunk, encoding, cb));
    }
    _final(cb) {
        if (this[kTls].secured || this.destroyed) super._final(cb);
        else this[kTls].waiting.push(() => super._final(cb));
    }
    connect(...args) {
        const options = args[0] && typeof args[0] === 'object' ? args[0] : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
        this._host = options.host;
        return super.connect(...args);
    }
    /// What is wrong with the peer's certificate, or null (Bun.connect's and Bun.listen's `handshake`).
    _info() { return this[kTls].info; }
    _verifyError() { return this[kTls].error || null; }
    _peer() { const t = this[kTls]; return this.destroyed ? null : t.info === null ? [] : t.info.peer; }
    getPeerCertificate(detailed) {
        const list = this._peer();
        return list === null ? null : list.length === 0 ? {} : certificateObject(list, detailed === true);
    }
    getPeerX509Certificate() {
        const list = this._peer();
        return list === null || list.length === 0 ? undefined : new (require('node/crypto').X509Certificate)(list[0]);
    }
    getCertificate() {
        const { info } = this[kTls];
        return this.destroyed ? null : info === null || info.own === null ? {} : certificateObject([info.own], false);
    }
    getX509Certificate() {
        const { info } = this[kTls];
        return this.destroyed || info === null || info.own === null ? undefined : new (require('node/crypto').X509Certificate)(info.own);
    }
    getProtocol() { const { info } = this[kTls]; return this.destroyed ? null : info === null ? null : info.version; }
    getCipher() {
        const { info } = this[kTls];
        if (this.destroyed || info === null) return this.destroyed ? null : undefined;
        return { name: info.cipher, standardName: info.standardName, version: info.version };
    }
    getEphemeralKeyInfo() {
        const { info, server } = this[kTls];
        if (server || this.destroyed) return null;
        return info === null || info.keyType === '' ? {} : { type: info.keyType, name: info.keyName, size: info.keyBits || undefined };
    }
    getSession() { return this[kTls].session; }
    setSession(session) { this[kTls].session = Buffer.from(session, 'latin1'); }
    getTLSTicket() { return undefined; }
    getSharedSigalgs() { return []; }
    isSessionReused() { const { info } = this[kTls]; return info !== null && info.resumed; }
    setServername(name) {
        if (typeof name !== 'string') throw codes.ERR_INVALID_ARG_TYPE('name', 'string', name);
        if (this[kTls].server) throw makeError(Error, 'ERR_TLS_SNI_FROM_SERVER', 'Cannot issue SNI from a TLS server-side socket');
        this[kTls].name = name;
    }
    setMaxSendFragment() { return true; }
    disableRenegotiation() {}
    enableTrace() {}
}

/// Node's SecureContext: here the settings it was made with.
class SecureContext {
    constructor(options = {}) {
        this.context = {};
        this.servername = options.servername;
        Object.defineProperty(this, kSettings, { value: tlsOptions.nodeSettings(options) });
    }
}
function createSecureContext(options = {}) {
    if (options === null) options = {};
    if (options.servername !== undefined && options.servername !== null && typeof options.servername !== 'string') throw new TypeError('servername argument must be an string');
    return new SecureContext(options);
}
const settingsOf = (context) => context[kSettings] || tlsOptions.nodeSettings(context);
Object.defineProperty(SecureContext, 'settingsOf', { value: settingsOf });  // for node:https

/// tls.createServer: a net.Server whose connections speak TLS as its server ('secureConnection' gives each).
class TLSServer extends net.Server {
    constructor(options, listener) {
        if (typeof options === 'function') { listener = options; options = {}; }
        super(Object.assign({}, options));
        options = options || {};
        if (options.servername !== undefined && options.servername !== null && typeof options.servername !== 'string') throw codes.ERR_INVALID_ARG_TYPE('options.servername', 'string', options.servername);
        if (options.SNICallback !== undefined && typeof options.SNICallback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('options.SNICallback', 'function', options.SNICallback);
        this._contexts = [];
        this._sni = options.SNICallback;
        this.setSecureContext(options);
        if (listener) this.on('secureConnection', listener);
    }
    /// The certificate, the key and the authorities of the connections from now on.
    setSecureContext(options) {
        const settings = options.secureContext ? settingsOf(options.secureContext) : tlsOptions.nodeSettings(options);
        const { requestCert, rejectUnauthorized } = this._options;
        const reject = rejectUnauthorized !== false && (rejectUnauthorized === true || process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
        this._tlsOptions = {
            ...settings, protocols: tlsOptions.protocolsOf(this._options.ALPNProtocols),
            verify: requestCert !== true ? kVerify.none : reject ? kVerify.require : kVerify.report,
        };
    }
    /// Another certificate for the clients that ask for a name; "*" stands for one label.
    addContext(servername, context) {
        if (!servername) throw makeError(Error, 'ERR_TLS_REQUIRED_SERVER_NAME', '"servername" is required parameter for Server.addContext');
        const pattern = new RegExp(`^${String(servername).replace(/([.^$+?\-\\[\]{}])/g, '\\$1').replaceAll('*', '[^.]*')}$`, 'i');
        this._contexts.push([pattern, context instanceof SecureContext ? context : createSecureContext(context)]);
    }
    _makeSocket(socketId) {
        const s = new TLSSocket(undefined, { ...this._options, isServer: true, secureContext: undefined, [kSettings]: this._tlsOptions });
        s[kTls].accepted = socketId;
        s._readAddresses(socketId);
        if (this._sni !== undefined || this._contexts.length > 0) nnet.tlsNames(socketId, (name) => this._chooseContext(s, socketId, name));
        return s;
    }
    _chooseContext(socket, id, name) {
        const use = (error, context) => {
            if (socket.destroyed) return;
            if (error) { socket.destroy(error); return; }
            const why = nnet.tlsUse(id, context ? { ...settingsOf(context), verify: this._tlsOptions.verify } : null);
            if (why !== '') socket.destroy(tlsOptions.opensslError(why));
        };
        if (name === '') use(null, null);
        else if (this._sni !== undefined) this._sni.call(this, name, use);
        else use(null, (this._contexts.findLast(([pattern]) => pattern.test(name)) || [])[1]);
    }
    _announce(socket) {
        const { handshakeTimeout = 120000 } = this._options;
        const timer = setTimeout(() => socket.destroy(makeError(Error, 'ERR_TLS_HANDSHAKE_TIMEOUT', 'TLS handshake timeout')), handshakeTimeout);
        const failed = (e) => this.emit('tlsClientError', e, socket);
        socket.once('error', failed);
        socket.once('close', () => clearTimeout(timer));
        socket.once('secure', () => {
            clearTimeout(timer);
            socket.removeListener('error', failed);
            this.emit('secureConnection', socket);
        });
        this.emit('connection', socket);
        // (The handshake can fail at once: its listeners are there first.)
        if (!socket.destroyed) socket._attach(socket[kTls].accepted);
        else nnet.close(socket[kTls].accepted);
    }
}

function connect(...args) {
    let options = {}, cb;
    if (typeof args[args.length - 1] === 'function') cb = args.pop();
    if (args[0] && typeof args[0] === 'object') options = Object.assign({}, args[0]);
    else { options.port = args[0]; if (typeof args[1] === 'string') options.host = args[1]; else if (args[1] && typeof args[1] === 'object') Object.assign(options, args[1]); if (args[2] && typeof args[2] === 'object') Object.assign(options, args[2]); }
    if (options.serverName) options.servername = options.serverName;  // Bun's name for it (Bun.sql, Bun.redis)
    if (options.servername !== undefined && options.servername !== null && typeof options.servername !== 'string') throw new TypeError('servername argument must be an string');
    const plain = options.socket;
    const socket = new TLSSocket(plain, { ...options, servername: options.servername || options.host });
    if (cb) socket.once('secureConnect', cb);
    if (!plain) {
        const to = options.path ? { path: options.path } : { port: options.port, host: options.host || 'localhost' };
        socket.connect({ ...to, timeout: options.timeout });
        if (options.timeout) socket.setTimeout(options.timeout);
    }
    return socket;
}

/// Whether a certificate is for a host: undefined, or the error that says why not.
function checkServerIdentity(hostname, cert) {
    const alt = cert && cert.subjectaltname, host = String(hostname).replace(/\.$/, '').toLowerCase();
    const names = [], ips = [];
    if (alt) {
        for (const part of String(alt).split(/,\s*/)) {
            if (part.startsWith('DNS:')) names.push(part.slice(4));
            else if (part.startsWith('IP Address:')) ips.push(part.slice(11).toLowerCase());
        }
    }
    const matches = (pattern) => {
        const p = pattern.replace(/\.$/, '').toLowerCase().split('.'), h = host.split('.');
        if (p.length !== h.length || p.includes('')) return false;
        // "*" only in the first label, and never directly under a top-level domain.
        if (p.slice(1).some((label, i) => label !== h[i + 1])) return false;
        if (!p[0].includes('*') || p[0].startsWith('xn--')) return p[0] === h[0];
        const [before, after, more] = p[0].split('*');
        return more === undefined && p.length > 2 && h[0].length >= before.length + after.length && h[0].startsWith(before) && h[0].endsWith(after);
    };
    let reason;
    if (net.isIP(host)) {
        const wanted = new net.SocketAddress({ address: host, family: net.isIPv6(host) ? 'ipv6' : 'ipv4' }).address;
        const same = (ip) => ip === host || (net.isIPv6(ip) && new net.SocketAddress({ address: ip, family: 'ipv6' }).address === wanted);
        if (!ips.some(same)) reason = `IP: ${host} is not in the cert's list: ${ips.join(', ')}`;
    } else if (names.length > 0) {
        if (!names.some(matches)) reason = `Host: ${host}. is not in the cert's altnames: ${alt}`;
    } else if (ips.length === 0 && cert && cert.subject && cert.subject.CN) {
        const cn = [].concat(cert.subject.CN);
        if (!cn.some(matches)) reason = `Host: ${host}. is not cert's CN: ${cert.subject.CN}`;
    } else {
        reason = 'Cert does not contain a DNS name';
    }
    if (reason === undefined) return undefined;
    const e = makeError(Error, 'ERR_TLS_CERT_ALTNAME_INVALID', `Hostname/IP does not match certificate's altnames: ${reason}`);
    e.reason = reason;
    e.host = hostname;
    e.cert = cert;
    return e;
}

for (const C of [TLSSocket, TLSServer, SecureContext]) native.kinds.callable(C);  // `C.call(this)` and `C()`, as in Node

const exports_ = module.exports = {
    TLSSocket,
    Server: TLSServer,
    SecureContext,
    connect,
    createServer: (options, listener) => new TLSServer(options, listener),
    createSecureContext,
    setDefaultCACertificates: tlsOptions.setDefaultCACertificates,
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
        if (type === 'default' && tlsOptions.currentDefaults() !== undefined) return tlsOptions.currentDefaults();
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
    DEFAULT_MIN_VERSION: internal.tlsMin || 'TLSv1.2',
    DEFAULT_MAX_VERSION: internal.tlsMax || 'TLSv1.3',
    DEFAULT_CIPHERS: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256',
    CLIENT_RENEG_LIMIT: 3,
    CLIENT_RENEG_WINDOW: 600,
};
