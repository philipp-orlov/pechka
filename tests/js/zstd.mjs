// Zstandard: Bun.zstdCompress(Sync) and zstdDecompress(Sync), node:zlib zstd, a zstd body through fetch, and the
// types Bun gives (gzipSync is a Uint8Array, zstd a Buffer). zstd.out is what Bun 1.3.0 prints.
const z = Bun.zstdCompressSync("hello hello hello"); console.log(z.constructor.name, z.length, Buffer.from(z).toString("hex"));
console.log(Bun.zstdDecompressSync(z).constructor.name, String(Bun.zstdDecompressSync(z)));
const p = Bun.zstdCompress("abc"); console.log(p instanceof Promise, (await p).length, String(await Bun.zstdDecompress(await p)));
console.log(Bun.zstdCompressSync("x".repeat(1000), { level: 19 }).length);
try { Bun.zstdDecompressSync(new Uint8Array([1,2,3])); } catch (e) { console.log("err", e.message, e.code); }
import zl from "zlib";
console.log(typeof zl.zstdCompressSync, typeof zl.createZstdCompress);
console.log(String(zl.zstdDecompressSync(zl.zstdCompressSync("via zlib"))));
console.log(Bun.gzipSync("a").constructor.name, Bun.deflateSync("a").constructor.name, Bun.gunzipSync(Bun.gzipSync("q")).constructor.name);
const big = "line\n".repeat(50000);
console.log(Bun.zstdCompressSync(big).length, String(Bun.zstdDecompressSync(Bun.zstdCompressSync(big))) === big);
const server = Bun.serve({ port: 0, fetch: () => new Response(Bun.zstdCompressSync(big), { headers: { 'content-encoding': 'zstd' } }) });
const r = await fetch(server.url);
console.log('fetch zstd', r.headers.get('content-encoding'), (await r.text()) === big);
server.stop();
// Frames of all sizes and levels come back as they were; one with a fault gives an error, or as many bytes.
{
    let seed = 1;
    const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    let bad = 0, refused = 0;
    for (let i = 0; i < 300; ++i) {
        const data = new Uint8Array(i < 200 ? random(5000) : i < 290 ? random(200000) : 300000 + random(300000));
        for (let at = 0; at < data.length;) {
            const n = Math.min(data.length - at, 1 + random(i % 5 ? 40 : 5000));
            if (at && random(3)) {
                const distance = 1 + random(Math.min(at, i % 3 ? 3000 : 12));
                for (let k = 0; k < n; ++k, ++at) data[at] = data[at - distance];
            } else {
                for (let k = 0; k < n; ++k) data[at++] = i % 4 ? 97 + random(1 + random(26)) : random(256);
            }
        }
        const packed = Bun.zstdCompressSync(data, { level: 1 + i % 19 });
        if (Buffer.compare(Bun.zstdDecompressSync(packed), data)) ++bad;
        // (Behind the head: a changed size of the content is another matter.)
        packed[9 + random(Math.max(packed.length - 9, 1))] ^= 1 << random(8);
        try {
            if (Bun.zstdDecompressSync(packed).length !== data.length) ++bad;
        } catch { ++refused; }
    }
    console.log('frames', bad, refused > 20);
}
