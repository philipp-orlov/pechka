// Classes of Node's modules called as the constructor functions they once were: `X.call(this)` with util.inherits, and `X()`.
const util = require('util');
const from = { zlib: ['Inflate', 'Deflate', 'Gzip', 'Gunzip', 'InflateRaw', 'DeflateRaw', 'Unzip', 'BrotliCompress', 'BrotliDecompress'],
    http: ['Agent', 'Server', 'IncomingMessage', 'OutgoingMessage'], https: ['Agent', 'Server'], net: ['Server', 'Socket'],
    stream: ['Readable', 'Writable', 'Duplex', 'Transform', 'PassThrough', 'Stream'], tls: ['Server', 'SecureContext', 'TLSSocket'],
    string_decoder: ['StringDecoder'], events: ['EventEmitter'], fs: ['Stats'] };
for (const [name, classes] of Object.entries(from)) {
    for (const c of classes) {
        const X = require(name)[c];
        function Own() { this.before = 1; X.call(this); }
        util.inherits(Own, X);
        const o = new Own();
        console.log(name, c, o instanceof X, o instanceof Own, o.before);
    }
}
for (const [name, c] of [['zlib', 'Inflate'], ['http', 'Agent'], ['net', 'Socket'], ['string_decoder', 'StringDecoder']]) {
    const X = require(name)[c];
    console.log(c, X() instanceof X, Object.getPrototypeOf(X()) === X.prototype);
}

// As pngjs and older packages do it.
const zlib = require('zlib');
function Count(opts) {
    if (!(this instanceof Count)) return new Count(opts);
    zlib.Inflate.call(this, opts);
    this.bytes = 0;
    this.on('data', (d) => { this.bytes += d.length; });
}
util.inherits(Count, zlib.Inflate);
const count = Count({ chunkSize: 1024 });
count.on('end', () => console.log('inflated', count.bytes));
count.end(zlib.deflateSync('x'.repeat(5000)));

const { StringDecoder } = require('string_decoder');
function Decoder() { StringDecoder.call(this, 'utf8'); }
util.inherits(Decoder, StringDecoder);
const d = new Decoder();
console.log(d.write(Buffer.from([0xe2, 0x82])) + d.write(Buffer.from([0xac])) + d.end());

const http = require('http');
function Server(handler) { http.Server.call(this, handler); this.served = 0; this.on('request', () => ++this.served); }
util.inherits(Server, http.Server);
const server = new Server((req, res) => res.end('hello from ' + req.url));
server.listen(0, '127.0.0.1', () => {
    function Request(options, cb) { http.ClientRequest.call(this, options, cb); }
    util.inherits(Request, http.ClientRequest);
    new Request({ host: '127.0.0.1', port: server.address().port, path: '/a' }, (res) => {
        let text = '';
        res.on('data', (b) => (text += b)).on('end', () => { console.log(res.statusCode, text, server.served); server.close(() => console.log('closed')); });
    }).end();
});

// A class stays one where Node has one.
for (const X of [zlib.ZstdCompress, URL, require('fs').Dirent, class Mine {}]) {
    try { X(); console.log('called'); } catch (e) { console.log(e instanceof TypeError); }
}
