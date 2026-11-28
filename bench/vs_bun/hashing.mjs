// Bun.hash (wyhash), CryptoHasher sha256 and md5 over 64 MB, 200,000 short Bun.hash calls.
const data = new Uint8Array(64 << 20).fill(3);
let x = Bun.hash(data);
x ^= BigInt(Number.parseInt(new Bun.CryptoHasher('sha256').update(data).digest('hex').slice(0, 8), 16));
x ^= BigInt(Number.parseInt(new Bun.CryptoHasher('md5').update(data).digest('hex').slice(0, 8), 16));
let s = 0n;
for (let i = 0; i < 200000; i++) s ^= Bun.hash('key' + i);
console.log(typeof x, typeof s);
