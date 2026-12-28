// Every level packs data that comes back whole, and a high one makes less of text than the first: at once, as a stream and in parts.
import zlib from 'node:zlib';

let seed = 7;
const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const words = Array.from({ length: 900 }, (_, i) => 'w' + (i * 7919 % 1000).toString(36));
const text = n => {
  let s = '';
  while (s.length < n) s += words[random(30) ? random(60) : random(900)] + (random(9) ? ' ' : '\n');
  return Buffer.from(s.slice(0, n));
};
const flat = (n, run) => {
  const b = Buffer.alloc(n);
  for (let at = 0; at < n; at += 1 + random(run)) b[at] = random(4);
  return b;
};
const inputs = {
  short: text(300),
  text: text(70_000),
  long: text(700_000),
  zeros: Buffer.alloc(200_000),
  flat: flat(300_000, 900),
  'flat, short runs': flat(150_000, 90),
  lines: Buffer.from('the same line again\n'.repeat(20_000)),
  random: Buffer.from(Uint32Array.from({ length: 60_000 }, () => random(0x7fffffff) * 2.7).buffer),
};
const stream = (data, options, by) => new Promise((resolve, reject) => {
  const made = [], z = zlib.createDeflateRaw(options);
  z.on('data', c => made.push(c)).on('end', () => resolve(Buffer.concat(made))).on('error', reject);
  for (let at = 0; at < data.length; at += by) z.write(data.subarray(at, at + by));
  z.end();
});
for (const [name, data] of Object.entries(inputs)) {
  const sizes = [], wrong = [];
  for (let level = 1; level <= 9; ++level) {
    const raw = zlib.deflateRawSync(data, { level });
    sizes[level] = raw.length;
    if (!zlib.inflateRawSync(raw).equals(data)) wrong.push('raw ' + level);
    if (!zlib.gunzipSync(zlib.gzipSync(data, { level })).equals(data)) wrong.push('gzip ' + level);
    if (!zlib.inflateSync(zlib.deflateSync(data, { level })).equals(data)) wrong.push('zlib ' + level);
    if (!zlib.inflateRawSync(await stream(data, { level }, 40_000)).equals(data)) wrong.push('stream ' + level);
  }
  console.log(name, wrong.join() || 'whole');
  // (Levels 7 to 9 do the same work in pechka, so that they make the same; of such words level 6 can make a little less than they do.)
  if (name === 'text' || name === 'long') console.log(sizes[9] <= sizes[7], sizes[7] < sizes[1]);
}
for (let level = 1; level <= 9; ++level) {
  const head = zlib.gzipSync(inputs.short, { level });
  console.log(level, zlib.deflateSync(inputs.short, { level }).subarray(0, 2).toString('hex'), head[8]);
}
