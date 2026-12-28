// What follows a stream, members of a gzip file, streams that are cut or wrong, in pieces of all sizes.
import zlib from 'node:zlib';
const run = (mk, parts) => new Promise((ok) => { const g = mk(), got = []; g.on('data', (c) => got.push(c)); g.on('error', (e) => ok(Buffer.concat(got).length + ' ' + e.code + ' ' + e.errno + ' ' + e.message)); g.on('end', () => ok('end ' + Buffer.concat(got).toString().slice(0, 60) + ' ' + g.bytesWritten)); for (const p of parts) g.write(p); g.end(); });
const a = zlib.gzipSync('first '), b = zlib.gzipSync('second'), z = Buffer.alloc(5), j = Buffer.from('junk'), d = zlib.deflateSync('zlib'), r = zlib.deflateRawSync('raw');
const all = Buffer.concat;
for (const [n, mk] of [['gunzip', zlib.createGunzip], ['inflate', zlib.createInflate], ['raw', zlib.createInflateRaw], ['unzip', zlib.createUnzip]])
  for (const [m, parts] of Object.entries({ two: [all([a, b])], twoParts: [a, b], byByte: [...all([a, b])].map((x) => Buffer.of(x)), zeros: [all([a, z])], zerosThen: [all([a, z, b])], junk: [all([a, j])], junkPart: [a, j], d: [d], dj: [d, j], dd: [d, d], r: [r], rj: [all([r, j])], none: [], empty: [''], cut: [a.subarray(0, 12)], cutTail: [a.subarray(0, a.length - 3)], cutHead: [a.subarray(0, 5)], badSum: [all([a.subarray(0, -8), Buffer.alloc(8)])], badLen: [all([a.subarray(0, -4), Buffer.alloc(4)])], j: [j], method: [Buffer.from([31, 139, 7, 0, 0, 0, 0, 0, 0, 3])], flags: [Buffer.from([31, 139, 8, 255, 0, 0, 0, 0, 0, 3])], big: [zlib.deflateSync('x', { windowBits: 15 }).fill(0x88, 0, 1)] }))
    console.log(n, m, await run(mk, parts));
for (const [k, s] of [['gzip', a], ['deflate', d], ['deflate-raw', r]]) for (const [m, parts] of Object.entries({ one: [s], junk: [s, j], junkIn: [all([s, j])], two: [s, s], cut: [s.subarray(0, -2)], none: [] })) {
  const t = new DecompressionStream(k), w = t.writable.getWriter(); (async () => { for (const p of parts) await w.write(p); await w.close(); })().catch(() => 0);
  try { console.log(k, m, await new Response(t.readable).text()); } catch (e) { console.log(k, m, e.name, e.code, e.message); } }
