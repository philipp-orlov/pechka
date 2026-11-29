// Bun.serve with many connections at once: past the first few, pechka serves them on helper loops and runs the
// handlers here. Every answer must reach its own request: sync and async handlers, bodies, params, requestIP, a reload
// and a stop while connections are open.
import net from 'node:net';

let n = 0;
const server = Bun.serve({
    port: 0,
    routes: {
        '/static': new Response('static'),
        '/user/:id': (req) => new Response('user ' + req.params.id),
    },
    async fetch(req, srv) {
        n++;
        const url = new URL(req.url);
        if (req.method === 'POST') return new Response('echo ' + (await req.text()));
        if (url.pathname === '/slow') {
            await Bun.sleep(Number(url.searchParams.get('ms')));
            return new Response('slow ' + url.searchParams.get('i'));
        }
        if (url.pathname === '/ip') return new Response(srv.requestIP(req).address.endsWith('127.0.0.1') ? 'loopback' : 'other');
        return new Response(url.pathname + ' ' + req.headers.get('x-n'));
    },
});
const base = 'http://127.0.0.1:' + server.port;

// One raw keep-alive connection: `count` requests one after another, each answer read by its Content-Length.
function conn(id, count) {
    return new Promise((resolve, reject) => {
        const s = net.connect(server.port, '127.0.0.1');
        let buf = '', i = 0, bad = 0;
        const ask = () => s.write('GET /c' + id + ' HTTP/1.1\r\nHost: x\r\nX-N: ' + i + '\r\n\r\n');
        s.on('connect', ask);
        s.on('data', (d) => {
            buf += d;
            for (;;) {
                const end = buf.indexOf('\r\n\r\n');
                if (end < 0) return;
                const len = Number(/content-length: (\d+)/i.exec(buf.slice(0, end))[1]);
                if (buf.length < end + 4 + len) return;
                const body = buf.slice(end + 4, end + 4 + len);
                buf = buf.slice(end + 4 + len);
                if (body !== '/c' + id + ' ' + i) bad++;
                if (++i === count) { s.end(); resolve(bad); return; }
                ask();
            }
        });
        s.on('error', reject);
    });
}

const bad = await Promise.all(Array.from({ length: 24 }, (_, k) => conn(k, 200)));
console.log('raw connections: 24 x 200, wrong answers', bad.reduce((a, b) => a + b, 0));

const texts = await Promise.all(Array.from({ length: 64 }, (_, i) =>
    fetch(base + '/slow?i=' + i + '&ms=' + (i % 7)).then((r) => r.text())));
console.log('async handlers in order:', texts.every((t, i) => t === 'slow ' + i));

const posts = await Promise.all(Array.from({ length: 32 }, (_, i) =>
    fetch(base + '/p', { method: 'POST', body: 'x'.repeat(i * 1000) + i }).then((r) => r.text())));
console.log('bodies:', posts.every((t, i) => t === 'echo ' + 'x'.repeat(i * 1000) + i));

const routes = await Promise.all(Array.from({ length: 32 }, (_, i) =>
    fetch(base + (i % 2 ? '/static' : '/user/' + i)).then((r) => r.text())));
console.log('routes:', routes.every((t, i) => t === (i % 2 ? 'static' : 'user ' + i)));

const ips = await Promise.all(Array.from({ length: 16 }, () => fetch(base + '/ip').then((r) => r.text())));
console.log('requestIP:', [...new Set(ips)].join());

server.reload({ routes: { '/static': new Response('reloaded') } });
console.log('after reload:', await (await fetch(base + '/static')).text());
console.log('fetch handler ran more than 4800 times:', n > 4800);

// Open connections with requests in flight, then stop.
const inflight = Array.from({ length: 12 }, () => fetch(base + '/slow?i=0&ms=200').then((r) => r.status, () => 'refused'));
await Bun.sleep(50);
server.stop(true);
const after = await fetch(base + '/x').then(() => 'answered', () => 'refused');
console.log('after stop:', after);
await Promise.allSettled(inflight);
console.log('done');
