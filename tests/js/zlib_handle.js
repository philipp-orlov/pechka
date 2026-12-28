// What packages use of the streams of node:zlib that Node has not documented: _handle.writeSync, _processChunk (pngjs, sync-inflate.js).
const z = require('zlib');
const text = Buffer.from('some text that repeats, some text that repeats. '.repeat(40)), say = (f) => { try { return f(); } catch (e) { return `${e.name} ${e.code} ${e.message}`; } };
for (const [pack, unpack] of [['Deflate', 'Inflate'], ['Gzip', 'Gunzip'], ['DeflateRaw', 'InflateRaw'], ['BrotliCompress', 'BrotliDecompress']]) {
    const finish = pack[0] === 'B' ? z.constants.BROTLI_OPERATION_FINISH : z.constants.Z_FINISH;
    const p = new z[pack]({ chunkSize: 64 }), u = new z[unpack]({ chunkSize: 100 });
    console.log(p._chunkSize, p._outBuffer.length, p._outOffset, p._writeState, p._finishFlushFlag === finish, p._maxOutputLength === require('buffer').kMaxLength, typeof p._handle.writeSync, p._closed);
    const packed = p._processChunk(text, finish), plain = u._processChunk(packed, finish);
    console.log(Buffer.isBuffer(packed), packed.length < 100, plain.equals(text), p._handle, u._handle, p._closed, p.bytesWritten);
    const s = z['create' + unpack](), out = Buffer.alloc(1000), got = [];
    let from = 0, left = packed.length;
    for (;;) {
        const r = s._handle.writeSync(finish, packed, from, left, out, 10, 700);
        got.push(Buffer.from(out.subarray(10, 710 - s._writeState[0])));
        console.log(r, s._writeState[0]);
        from += left - s._writeState[1]; left = s._writeState[1];
        if (s._writeState[0] !== 0) break;
    }
    console.log(Buffer.concat(got).equals(text), left);
    console.log(say(() => new z[unpack]()._processChunk(Buffer.from('no such thing as this'), finish)));
}
const s = new z.Inflate(); s._processChunk(z.deflateSync(text), z.constants.Z_FINISH, (...a) => console.log('called', a, size)); let size = 0; s.on('data', (d) => (size += d.length));
const c = z.createGzip(); c.close(() => console.log('closed', c._handle, c._closed));
const bad = new z.Inflate(); bad.on('error', (e) => console.log('error', e.code, e.message));
bad._handle.writeSync(4, Buffer.from('nonsense'), 0, 8, Buffer.alloc(10), 0, 10);
