// node:zlib brotli: sync, params, errors, the output cap, a stream fed in pieces, the callback form.
const zlib = require('zlib');
const { BROTLI_PARAM_QUALITY, BROTLI_PARAM_LGWIN } = zlib.constants;
const c = zlib.brotliCompressSync('hello hello hello', { params: { [BROTLI_PARAM_QUALITY]: 4 } });
console.log(c.length, zlib.brotliDecompressSync(c).toString());
try { zlib.brotliDecompressSync(Buffer.from('garbage data here')); } catch (e) { console.log(e.name, e.message, e.code, e.errno); }
try { zlib.brotliDecompressSync(c.subarray(0, 4)); } catch (e) { console.log(e.name, e.message, e.code, e.errno); }
const big = Buffer.from('The quick brown fox. '.repeat(100000));
const b2 = zlib.brotliCompressSync(big, { params: { [BROTLI_PARAM_QUALITY]: 5, [BROTLI_PARAM_LGWIN]: 18 } });
console.log(b2.length < 2000, zlib.brotliDecompressSync(b2).equals(big));
try { zlib.brotliDecompressSync(b2, { maxOutputLength: 100 }); } catch (e) { console.log(e.name, e.message, e.code); }
const s = zlib.createBrotliDecompress();
const out = [];
s.on('data', (d) => out.push(d));
s.on('end', () => {
    console.log('stream', Buffer.concat(out).equals(big));
    zlib.brotliCompress('x', (e, r) => console.log('callback', e, zlib.brotliDecompressSync(r).toString()));
});
for (let i = 0; i < b2.length; i += 300) s.write(b2.subarray(i, i + 300));
s.end();
