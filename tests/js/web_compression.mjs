// CompressionStream and DecompressionStream.
import zlib from 'node:zlib';
import * as web from 'node:stream/web';
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name + ': ' + e.message + ' | ' + e.code; } };
for (const C of [CompressionStream, DecompressionStream]) {
  console.log(C.name, C.length, Object.getPrototypeOf(C.prototype) === Object.prototype, C.prototype[Symbol.toStringTag]);
  for (const k of ['readable', 'writable']) { const d = Object.getOwnPropertyDescriptor(C.prototype, k); console.log(' ', k, typeof d.get, d.set, d.enumerable, d.configurable); }
}
for (const f of ['gzip', 'deflate', 'deflate-raw', 'brotli', 'zstd', 'GZIP', 'x', undefined, null, 5]) console.log(String(f), '|', tr(() => { new CompressionStream(f); return 'ok'; }), '|', tr(() => { new DecompressionStream(f); return 'ok'; }));
console.log(tr(() => new CompressionStream()));
const cs = new CompressionStream('gzip');
console.log(cs.readable instanceof ReadableStream, cs.writable instanceof WritableStream, String(cs), cs.readable === cs.readable, Object.keys(cs));
console.log(web.CompressionStream === CompressionStream, web.DecompressionStream === DecompressionStream, Object.keys(web).sort().join(' '));

async function round(f, data) {
  const c = new Blob([data]).stream().pipeThrough(new CompressionStream(f));
  const bytes = new Uint8Array(await new Response(c).arrayBuffer());
  const back = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(f))).text();
  return [f, bytes.length < data.length / 10, f === 'deflate-raw' || f === 'brotli' ? '' : Array.from(bytes.slice(0, 2)).join(','), back === data];
}
const text = 'hello hello hello '.repeat(1000);
for (const f of ['gzip', 'deflate', 'deflate-raw', 'brotli', 'zstd']) console.log(await round(f, text));

// With node:zlib's output and input.
const sample = 'abc'.repeat(100);
const full = { gzip: zlib.gzipSync(sample), deflate: zlib.deflateSync(sample), 'deflate-raw': zlib.deflateRawSync(sample), brotli: zlib.brotliCompressSync(sample), zstd: zlib.zstdCompressSync(sample) };
const back = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, 'deflate-raw': zlib.inflateRawSync, brotli: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };
const through = (stream, bytes) => new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
const outcome = (p) => p.then((b) => 'ok ' + b.byteLength, (e) => e.constructor.name + ' ' + e.code + ' ' + e.message);
for (const f of Object.keys(full)) {
  const junk = new Uint8Array(full[f].length + 3); junk.set(full[f]);
  console.log(f, '|', new TextDecoder().decode(await through(new DecompressionStream(f), full[f])) === sample, back[f](Buffer.from(await through(new CompressionStream(f), sample))).toString() === sample,
    '|', await outcome(through(new DecompressionStream(f), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))),
    '|', await outcome(through(new DecompressionStream(f), new Uint8Array(0))),
    '|', await outcome(through(new DecompressionStream(f), full[f].slice(0, full[f].length - 3))),
    '|', f === 'zstd' ? '' : await outcome(through(new DecompressionStream(f), junk)));
}

// The chunks: a BufferSource, or a string.
for (const v of [5, {}, null, undefined, [1, 2]]) { const w = new CompressionStream('gzip').writable.getWriter(); console.log(String(v), await w.write(v).then(() => 'ok', (e) => e.constructor.name + ': ' + e.message + ' ' + e.code)); }
const cs2 = new CompressionStream('deflate'); const w2 = cs2.writable.getWriter();
w2.write(new Uint16Array([1, 2, 3])); w2.write(new ArrayBuffer(4)); w2.write(new DataView(new ArrayBuffer(2))); w2.write('text'); w2.close();
const parts = []; for await (const c of cs2.readable) parts.push(c);
console.log(parts.every((c) => c.constructor === Uint8Array), zlib.inflateSync(Buffer.concat(parts)).toString('hex'));

// An error reaches the reader and the writer.
const ds = new DecompressionStream('gzip'); const dw = ds.writable.getWriter(); const dr = ds.readable.getReader();
const settled = [dw.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).then(() => 'write ok', (e) => 'write rejected ' + e.message), dw.close().then(() => 'close ok', (e) => 'close rejected ' + e.message), dr.read().then((v) => JSON.stringify(v), (e) => 'read rejected ' + e.message)];
console.log(await Promise.all(settled));
// A source that closes with its chunks queued.
const queued = new ReadableStream({ start(c) { c.enqueue(full.gzip.subarray(0, 10)); c.enqueue(full.gzip.subarray(10)); c.close(); } });
console.log(await new Response(queued.pipeThrough(new DecompressionStream('gzip'))).text() === sample);
// A large gzip file, whose checksum is made on another thread: the same bytes for every length around the border.
for (const size of [(4 << 20) - 1, 4 << 20, (5 << 20) + 3]) for (const level of [undefined, 1, 9]) {
  const large = Buffer.alloc(size, 'one line, and again\n'); large.write('another', size - 100);
  const packed = Buffer.from(Bun.gzipSync(large, { level })), raw = Buffer.from(Bun.deflateSync(large, { level }));
  console.log(packed.subarray(10, -8).equals(raw), packed.readUInt32LE(packed.length - 8) === Bun.hash.crc32(large), packed.readUInt32LE(packed.length - 4) === size, Buffer.from(Bun.gunzipSync(packed)).equals(large));
}
