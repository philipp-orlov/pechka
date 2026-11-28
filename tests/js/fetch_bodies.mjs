// The body of a fetch response read every way (it is a stream only when a program asks for one), its headers, a
// redirect, an abort, and a server that answers with a fetch response. The output is Bun 1.3.0's.
const big = 'payload '.repeat(40000);
const origin = Bun.serve({
    port: 0,
    async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/big') return new Response(big, { headers: { 'x-a': '1', 'X-B': 'two', 'set-cookie': 'a=1' } });
        if (u.pathname === '/json') return Response.json({ ok: true, n: [1, 2, 3] });
        if (u.pathname === '/redirect') return Response.redirect('/json', 302);
        if (u.pathname === '/empty') return new Response(null, { status: 204 });
        if (u.pathname === '/echo') return new Response(await req.text(), { status: 201, statusText: 'Made' });
        if (u.pathname === '/slow') return new Response(new ReadableStream({ async start(c) { for (let i = 0; i < 5; i++) { c.enqueue(new TextEncoder().encode('part' + i + ';')); await Bun.sleep(5); } c.close(); } }));
        if (u.pathname === '/form') return new Response('a=1&b=two', { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
        return new Response('hello ' + u.pathname);
    },
});
const base = `http://127.0.0.1:${origin.port}`;
const proxy = Bun.serve({ port: 0, fetch: (req) => fetch(base + new URL(req.url).pathname) });
const out = [];
const log = (...a) => out.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));

let r = await fetch(base + '/x');
log('text', r.status, r.ok, r.statusText, r.bodyUsed, await r.text(), r.bodyUsed);
try { await r.text(); log('second read gave a value'); } catch (e) { log('second read:', e.constructor.name); }
r = await fetch(base + '/big');
log('headers', r.headers.get('x-a'), r.headers.get('x-b'), r.headers.get('content-type'), r.headers.getSetCookie(), [...r.headers.keys()].filter((k) => k.startsWith('x-') || k === 'set-cookie').join(','));
log('bytes', (await r.bytes()).length);
r = await fetch(base + '/big'); log('arrayBuffer', (await r.arrayBuffer()).byteLength);
r = await fetch(base + '/big'); { const b = await r.blob(); log('blob', b.size, b.type); }
r = await fetch(base + '/json'); log('json', await r.json(), r.headers.get('content-type'));
r = await fetch(base + '/redirect'); log('redirect', r.status, r.redirected, r.url.endsWith('/json'), await r.json());
r = await fetch(base + '/redirect', { redirect: 'manual' }); log('manual', r.status, r.headers.get('location'), (await r.text()).length);
r = await fetch(base + '/empty'); log('empty', r.status, await r.text());
r = await fetch(base + '/echo', { method: 'POST', body: 'sent body', headers: { 'X-Custom': 'v' } }); log('echo', r.status, r.statusText, await r.text());
r = await fetch(base + '/form'); { const f = await r.formData(); log('form', f.get('a'), f.get('b')); }
// The stream, after part of the body is here and before.
r = await fetch(base + '/big'); { const reader = r.body.getReader(); let n = 0; for (;;) { const { value, done } = await reader.read(); if (done) break; n += value.length; } log('reader', n, r.bodyUsed); }
r = await fetch(base + '/slow'); { let s = ''; for await (const chunk of r.body) s += new TextDecoder().decode(chunk); log('slow stream', s); }
r = await fetch(base + '/slow'); log('slow text', await r.text());
r = await fetch(base + '/big'); await Bun.sleep(20); { const c = r.clone(); const [a, b] = await Promise.all([r.text(), c.text()]); log('clone', a.length, b.length, a === b); }
r = await fetch(base + '/big'); { const again = new Response(r.body, { status: 202 }); log('rewrapped', again.status, (await again.text()).length); }
r = await fetch(base + '/big'); log('locked', r.body.locked, r.bodyUsed); r.body.getReader(); try { await r.text(); log('read a locked body'); } catch (e) { log('a locked body is not read'); }
// Through a second server that answers with a fetch response.
r = await fetch(`http://127.0.0.1:${proxy.port}/big`); log('proxied', r.status, (await r.text()).length, r.headers.get('x-a'));
r = await fetch(`http://127.0.0.1:${proxy.port}/slow`); log('proxied slow', await r.text());
// Abort before and during.
{ const c = new AbortController(); c.abort(); try { await fetch(base + '/x', { signal: c.signal }); log('no abort'); } catch (e) { log('aborted before:', e.name); } }
{ const c = new AbortController(); const p = fetch(base + '/slow', { signal: c.signal }).then((x) => x.text()); setTimeout(() => c.abort(), 8); try { await p; log('no abort'); } catch (e) { log('aborted during:', e.name); } }
{ const req = new Request(base + '/x'); log('request signal', req.signal.aborted, req.signal === req.signal, typeof req.signal.addEventListener); const c2 = new Request(req); log('copied', c2.signal.aborted, (await (await fetch(c2)).text())); }
// Bun.write of a response, and many at once.
{ const f = `${require('node:os').tmpdir()}/pechka-fetch-bodies-${process.pid}.bin`; const n = await Bun.write(f, await fetch(base + '/big')); log('written', n, (await Bun.file(f).text()).length); require('node:fs').unlinkSync(f); }
{ const all = await Promise.all(Array.from({ length: 30 }, (_, i) => fetch(base + '/p' + i).then((x) => x.text()))); log('many', all.length, all[7], all[29]); }
proxy.stop(true); origin.stop(true);
console.log(out.join('\n'));
