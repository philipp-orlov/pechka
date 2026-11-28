// gzip and zstd of 32 MB of text, and back.
const text = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(750000));
const gz = Bun.gzipSync(text);
const zs = Bun.zstdCompressSync(text);
const a = Bun.gunzipSync(gz).length, b = Bun.zstdDecompressSync(zs).length;
console.log(a === text.length, b === text.length);
