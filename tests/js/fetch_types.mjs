async function main() {
    const h = new Headers({ 'Content-Type': 'text/plain', 'X-A': '1' });
    h.append('x-a', '2');
    h.append('Set-Cookie', 'a=1');
    h.append('Set-Cookie', 'b=2');
    console.log(h.get('x-a'), h.get('content-type'), h.has('X-A'), h.getSetCookie(), [...h.keys()]);
    const r = new Response('hello', { status: 201, headers: { 'x-y': 'z' } });
    console.log(r.status, r.ok, r.headers.get('content-type'), await r.clone().text(), r.bodyUsed);
    console.log(await r.text(), r.bodyUsed);
    try { await r.text(); } catch (e) { console.log('second read', e.constructor.name); }
    const j = Response.json({ a: [1, 2] });
    console.log(j.headers.get('content-type'), await j.json());
    const req = new Request('https://example.com/x?y=1', { method: 'post', body: JSON.stringify({ q: 1 }), headers: { 'content-type': 'application/json' } });
    console.log(req.method, req.url, await req.json());
    const blob = new Blob(['ab', new Uint8Array([99, 100])], { type: 'Text/Plain' });
    console.log(blob.size, blob.type, await blob.text(), await blob.slice(1, 3).text(), new Uint8Array(await blob.arrayBuffer()));
    const f = new File(['x'], 'a.txt', { type: 'text/plain' });
    console.log(f.name, f.size, f instanceof Blob);
    const fd = new FormData();
    fd.append('field', 'value');
    fd.append('file', new Blob(['content'], { type: 'text/plain' }), 'c.txt');
    const encoded = new Response(fd);
    const ct = encoded.headers.get('content-type');
    const back = await new Response(await encoded.arrayBuffer(), { headers: { 'content-type': ct } }).formData();
    console.log(ct.startsWith('multipart/form-data; boundary='), back.get('field'), back.get('file').name, await back.get('file').text());
    const stream = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('st')); c.enqueue(new TextEncoder().encode('ream')); c.close(); } }));
    console.log(await stream.text());
    const red = Response.redirect('https://a.example/', 301);
    console.log(red.status, red.headers.get('location'));
    const d = await fetch('data:text/plain;base64,aGVsbG8=');
    console.log(d.headers.get('content-type'), await d.text());
    const self = await fetch(new URL(import.meta.url));
    console.log((await self.text()).length > 100, self.headers.get('content-type'));
    const params = new Response(new URLSearchParams({ a: '1 2' }));
    console.log(params.headers.get('content-type'), await params.text());
}
await main();
