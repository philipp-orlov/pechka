// The request of a route has its cookies, and the answer sends what the handler changed in them, as in Bun 1.5.0.
const s = Bun.serve({
    port: 0,
    routes: {
        '/a/:id': (r) => {
            const c = r.cookies, seen = [Object.prototype.toString.call(r), r instanceof Request, c instanceof Bun.CookieMap, c === r.cookies, c.get('x'), c.get('y'), c.size, r.params.id];
            c.set('n', 'v w');
            c.delete('x');
            return Response.json(seen);
        },
        '/own': (r) => { r.cookies.set('q', '1', { httpOnly: true }); return new Response('x', { headers: { 'set-cookie': 'own=1' } }); },
        '/read': (r) => new Response(String(r.cookies.get('nothing'))),
        '/async': async (r) => { await 1; r.cookies.set('late', '2'); return new Response(new Blob(['b'], { type: 'text/x' })); },
        '/stream': (r) => { r.cookies.set('s', '3'); return new Response(new ReadableStream({ async pull(c) { await Bun.sleep(1); c.enqueue('st'); c.close(); } })); },
        '/file': (r) => { r.cookies.set('f', '4'); return new Response(Bun.file(import.meta.path).slice(0, 5)); },
        '/shown': (r) => new Response(Bun.inspect(r).split('\n')[0]),
        '/method': { POST: async (r) => { r.cookies.set('b', await r.text()); return new Response(null, { status: 204 }); } },
    },
    fetch(r) { return new Response(`${Object.prototype.toString.call(r)} ${'cookies' in r} ${'params' in r}`); },
});
for (const [path, init] of [['/a/5'], ['/own'], ['/read'], ['/async'], ['/stream'], ['/file'], ['/shown'], ['/method', { method: 'POST', body: 'text' }], ['/other']]) {
    const r = await fetch(new URL(path, s.url), { ...init, headers: { cookie: 'x=1; y=%20z' } });
    console.log(path, r.status, r.headers.getSetCookie(), r.headers.get('content-type'), JSON.stringify(await r.text()));
}
s.stop(true);
