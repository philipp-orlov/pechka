// What a server sends in pieces, or breaks off, comes the same with one request under way and with many.
import net from 'node:net';
import http from 'node:http';
import { gzipSync } from 'node:zlib';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = net.createServer((c) => {
    c.on('error', () => {});
    c.on('data', async (d) => {
        const path = String(d).split(' ')[1];
        if (path === '/whole') return c.write('HTTP/1.1 200 OK\r\ncontent-length: 5\r\nx-a: 1\r\n\r\nwhole');
        if (path === '/empty') return c.write('HTTP/1.1 204 No Content\r\n\r\n');
        if (path === '/moved') return c.write('HTTP/1.1 302 Found\r\nlocation: /whole\r\ncontent-length: 4\r\n\r\ngone');
        if (path === '/pieces') {
            for (const part of ['HTTP/1.1 200 OK\r\ncontent-le', 'ngth: 9\r\n\r\n', 'one', 'two', 'six']) { c.write(part); await wait(5); }
            return;
        }
        if (path === '/big') {
            c.write('HTTP/1.1 200 OK\r\ncontent-length: 3000000\r\n\r\n');
            for (let i = 0; i < 30; i++) c.write(Buffer.alloc(100000, 65 + i % 26));
            return;
        }
        if (path === '/gzip') {
            const z = gzipSync('packed text');
            c.write(`HTTP/1.1 200 OK\r\ncontent-encoding: gzip\r\ncontent-length: ${z.length}\r\n\r\n`);
            c.write(z.subarray(0, 12));
            await wait(5);
            return c.write(z.subarray(12));
        }
        if (path === '/broken') { c.write('HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\nhalf'); await wait(5); return c.destroy(); }
        if (path === '/close') return c.end('HTTP/1.1 200 OK\r\n\r\nto the end');
        // '/hang': the head only.
        c.write('HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\n');
    });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function text(path) {
    try {
        const res = await fetch(base + path);
        const body = await res.text();
        return `${path} ${res.status} ${res.redirected} ${body.length > 20 ? `${body.length} ${body[0]}${body[1500000]}${body.at(-1)}` : body}`;
    } catch (e) { return `${path} ${e.code}`; }
}
async function stream(path) {
    const res = await fetch(base + path);
    let n = 0;
    for await (const part of res.body) n += part.length;
    return `${path} stream ${n}`;
}
async function aborted() {
    const stop = new AbortController();
    const res = await fetch(base + '/hang', { signal: stop.signal });
    setTimeout(() => stop.abort(), 5);
    try { return await res.text(); } catch (e) { return `/hang ${res.status} ${e.name}`; }
}
function node(path) {
    return new Promise((r) => http.get(base + path, (res) => {
        let all = '';
        res.setEncoding('utf8').on('data', (d) => { all += d; }).on('end', () => r(`${path} node ${res.statusCode} ${all.length} ${res.complete}`));
    }));
}
const paths = ['/whole', '/empty', '/moved', '/pieces', '/big', '/gzip', '/broken', '/close'];
const all = [...paths.map((p) => () => text(p)), () => stream('/big'), () => stream('/pieces'), aborted, () => node('/pieces'), () => node('/big')];
const alone = [];
for (const f of all) alone.push(await f());
console.log(alone.join('\n'));
const together = await Promise.all([...all, ...all, ...all].map((f) => f()));
console.log(together.every((t, i) => t === alone[i % all.length]));
process.exit(0);
