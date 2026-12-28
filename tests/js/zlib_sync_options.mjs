// finishFlush and dictionary in the calls that do all at once.
import zlib from 'node:zlib';
const c = zlib.constants, text = Buffer.from('some text with words, and some text with more words'), dictionary = Buffer.from('some text with words'), t = (n, f) => { let r; try { r = f(); r = r.length + ' ' + (r.length > 60 ? '' : JSON.stringify(r.toString('latin1'))); } catch (e) { r = e.name + ' ' + e.code + ' ' + e.message; } console.log(n, r); };
const gz = zlib.gzipSync(text), de = zlib.deflateSync(text, { dictionary }), raw = zlib.deflateRawSync(text, { dictionary }), br = zlib.brotliCompressSync(text);
t('dictionary', () => zlib.inflateSync(de, { dictionary })); t('raw', () => zlib.inflateRawSync(raw, { dictionary })); t('no dictionary', () => zlib.inflateSync(de)); t('wrong one', () => zlib.inflateSync(de, { dictionary: Buffer.from('x') })); t('raw none', () => zlib.inflateRawSync(raw));
console.log(de.length < zlib.deflateSync(text).length, de.subarray(0, 6).toString('hex'));
for (const f of ['Z_NO_FLUSH', 'Z_PARTIAL_FLUSH', 'Z_SYNC_FLUSH', 'Z_FULL_FLUSH', 'Z_FINISH']) { t('cut ' + f, () => zlib.gunzipSync(gz.subarray(0, 30), { finishFlush: c[f] })); t('whole ' + f, () => zlib.gunzipSync(gz, { finishFlush: c[f] })); t('empty ' + f, () => zlib.gunzipSync(Buffer.alloc(0), { finishFlush: c[f] })); }
t('bad', () => zlib.gunzipSync(text, { finishFlush: c.Z_SYNC_FLUSH })); t('br cut', () => zlib.brotliDecompressSync(br.subarray(0, 20), { finishFlush: c.BROTLI_OPERATION_FLUSH })); t('br', () => zlib.brotliDecompressSync(br, { finishFlush: c.BROTLI_OPERATION_FLUSH }));
t('sync gzip', () => zlib.gzipSync('', { finishFlush: c.Z_SYNC_FLUSH }).subarray(-5)); t('sync raw', () => zlib.inflateRawSync(zlib.deflateRawSync(text, { finishFlush: c.Z_SYNC_FLUSH }), { finishFlush: c.Z_SYNC_FLUSH }));
t('max', () => zlib.gunzipSync(gz, { finishFlush: c.Z_SYNC_FLUSH, maxOutputLength: 5 }));
