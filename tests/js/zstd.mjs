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
