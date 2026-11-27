const zlib = require('zlib');
const { promisify } = require('util');
const text = 'hello hello hello hello '.repeat(100);
for (const [c, d] of [['gzipSync', 'gunzipSync'], ['deflateSync', 'inflateSync'], ['deflateRawSync', 'inflateRawSync']]) {
    const z = zlib[c](text);
    console.log(c, z.length < text.length, zlib[d](z).toString() === text);
}
console.log('unzip', zlib.unzipSync(zlib.gzipSync('a')).toString(), zlib.unzipSync(zlib.deflateSync('b')).toString());
try { zlib.gunzipSync(Buffer.from('not gzip')); } catch (e) { console.log('error', e.code); }
try { zlib.gunzipSync(zlib.gzipSync(Buffer.alloc(100000)), { maxOutputLength: 1000 }); } catch (e) { console.log('cap', e.code); }
console.log('crc32', zlib.crc32('hello'), zlib.crc32('lo', zlib.crc32('hel')));
zlib.gzip('cb form', (err, z) => {
    zlib.gunzip(z, (err2, back) => console.log('callback', err, err2, back.toString()));
});
promisify(zlib.deflate)('promise form').then((z) => console.log('promise', zlib.inflateSync(z).toString()));
const { pipeline, Readable, Writable } = require('stream');
const chunks = [];
pipeline(Readable.from(['stream ', 'of ', 'pieces']), zlib.createGzip(), zlib.createGunzip(),
    new Writable({ write(c, e, cb) { chunks.push(c); cb(); } }), (err) => console.log('pipeline', err, Buffer.concat(chunks).toString()));
