// Data with rows, whose matches go on at the same distance behind a byte that is not the same, and repeats that are far away: what
// each level packs comes back whole and is small.
import zlib from 'node:zlib';

let seed = 5;
const random = (n) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff, (seed >>> 8) % n);
const size = 1 << 20;
const make = (f) => { const b = Buffer.alloc(size); for (let i = 0; i < size; i++) b[i] = f(i); return b; };
const records = Buffer.alloc(size);
for (let i = 0, row = 0; i + 32 <= size; i += 32, row++) {
  records.writeUInt32LE(row, i);
  records.writeUInt32LE(1_700_000_000 + 7 * row, i + 4);
  records.write(['active', 'closed', 'pending'][random(3)], i + 8);
  records.writeDoubleLE(random(100_000) / 100, i + 16);
}
const noise = make(() => random(256));
const inputs = {
  picture: make((i) => { const x = Math.floor(i / 3) & 1023, y = Math.floor(i / 3072); return [x >> 2, y >> 2, (x + y) >> 3][i % 3]; }),
  wave: make((i) => ((i * 7919) >> 8) ^ (i >> 12)),
  doubles: Buffer.from(Float64Array.from({ length: size / 8 }, (_, i) => i).buffer),
  records,
  hex: Buffer.from(noise.subarray(0, size / 2).toString('hex')),
  far: Buffer.concat([noise, noise, noise.subarray(1000)]),
};
// The most that a level may leave, in thousandths of the data.
const most = { picture: [200, 380], wave: [130, 380], doubles: [140, 460], records: [500, 600], hex: [540, 600], far: [360, 1010] };
for (const [name, data] of Object.entries(inputs)) {
  const wrong = [];
  for (const level of [1, 3, 5]) {
    const packed = Bun.zstdCompressSync(data, { level });
    if (!Buffer.from(Bun.zstdDecompressSync(packed)).equals(data)) wrong.push('zstd ' + level);
    if (packed.length > data.length / 1000 * most[name][0]) wrong.push(`zstd ${level} makes ${packed.length}`);
  }
  for (const level of [1, 3, 6, 9]) {
    const packed = zlib.gzipSync(data, { level });
    if (!zlib.gunzipSync(packed).equals(data)) wrong.push('gzip ' + level);
    if (packed.length > data.length / 1000 * most[name][1]) wrong.push(`gzip ${level} makes ${packed.length}`);
  }
  console.log(name, wrong.join() || 'good');
}
