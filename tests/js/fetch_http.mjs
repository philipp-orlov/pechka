const server = Bun.serve({
    port: 0,
    routes: {
        '/hello': new Response('hello from serve'),
        '/json': () => Response.json({ ok: true, list: [1, 2] }),
        '/redirect': () => Response.redirect('/hello', 302),
        '/post-redirect': () => new Response(null, { status: 303, headers: { location: '/method' } }),
        '/method': (req) => new Response(req.method),
        '/echo': async (req) => new Response(`${req.method} ${req.headers.get('x-test')} ${await req.text()}`),
        '/big': () => new Response('x'.repeat(1 << 20)),
        '/slow': async () => { await Bun.sleep(200); return new Response('late'); },
    },
});
const base = `http://localhost:${server.port}`;
const r = await fetch(`${base}/hello`);
console.log(r.status, r.ok, r.headers.get('content-type'), await r.text(), r.url.endsWith('/hello'));
console.log(await (await fetch(`${base}/json`)).json());
const red = await fetch(`${base}/redirect`);
console.log(red.status, red.redirected, red.url.endsWith('/hello'), await red.text());
const manual = await fetch(`${base}/redirect`, { redirect: 'manual' });
console.log(manual.status, manual.headers.get('location'));
console.log(await (await fetch(`${base}/post-redirect`, { method: 'POST', body: 'x' })).text());
console.log(await (await fetch(`${base}/echo`, { method: 'PUT', headers: { 'X-Test': 'yes' }, body: JSON.stringify({ a: 1 }) })).text());
const big = await fetch(`${base}/big`);
let n = 0;
for await (const chunk of big.body) n += chunk.length;
console.log('streamed', n);
const missing = await fetch(`${base}/missing`);
console.log(missing.status, await missing.text());
const ac = new AbortController();
setTimeout(() => ac.abort(), 20);
try { await fetch(`${base}/slow`, { signal: ac.signal }); } catch (e) { console.log('aborted', e.name); }
try { await fetch('http://127.0.0.1:1/'); } catch (e) { console.log('refused', e.code); }
const all = await Promise.all(Array.from({ length: 50 }, (_, i) => fetch(`${base}/method`).then((x) => x.text())));
console.log('parallel', all.length, all.every((x) => x === 'GET'));
server.stop();
