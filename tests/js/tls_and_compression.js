// Bun.serve and https.createServer over TLS, fetch and https.get as clients, and fetch's gzip and deflate bodies.
import { readFileSync } from 'fs';
import https from 'https';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const cert = readFileSync(dir + 'test-cert.pem', 'utf8');
const key = readFileSync(dir + 'test-key.pem', 'utf8');
const text = 'compressible line\n'.repeat(5000);

const server = Bun.serve({
    port: 0,
    tls: { cert, key },
    fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/gzip') return new Response(Bun.gzipSync(text), { headers: { 'content-encoding': 'gzip' } });
        if (path === '/deflate') return new Response(zlib.deflateSync(text), { headers: { 'content-encoding': 'deflate' } });
        return new Response(`hello ${new URL(req.url).protocol} ${req.headers.get('accept-encoding')}`);
    },
});
const insecure = { tls: { rejectUnauthorized: false } };
console.log(String(server.url).startsWith('https://localhost:'));
console.log(await (await fetch(server.url, insecure)).text());
try { await fetch(server.url); } catch (e) { console.log('untrusted:', e.code); }
const g = await fetch(new URL('/gzip', server.url), insecure);
console.log('gzip', g.headers.get('content-encoding'), (await g.text()) === text);
console.log('deflate', (await (await fetch(new URL('/deflate', server.url), insecure)).text()) === text);
const raw = await fetch(new URL('/gzip', server.url), { ...insecure, decompress: false });
console.log('raw', (await raw.arrayBuffer()).byteLength < text.length);
server.stop();

const hs = https.createServer({ cert, key }, (req, res) => res.end(`node https ${req.socket.encrypted}`));
hs.listen(0, '127.0.0.1', () => {
    https.get({ host: '127.0.0.1', port: hs.address().port, rejectUnauthorized: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => { console.log(res.statusCode, body); hs.close(); });
    });
});
