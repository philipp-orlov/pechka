async function main() {
    const rs = new ReadableStream({
        start(c) { c.enqueue('a'); c.enqueue('b'); },
        pull(c) { c.enqueue('c'); c.close(); },
    });
    const parts = [];
    for await (const x of rs) parts.push(x);
    console.log('iterate', parts.join(''));

    const upper = new TransformStream({ transform(chunk, c) { c.enqueue(chunk.toUpperCase()); } });
    const got = [];
    await ReadableStream.from(['x', 'y']).pipeThrough(upper).pipeTo(new WritableStream({ write(c) { got.push(c); } }));
    console.log('pipe', got.join(''));

    const [t1, t2] = ReadableStream.from([1, 2, 3]).tee();
    const r1 = [], r2 = [];
    for await (const v of t1) r1.push(v);
    for await (const v of t2) r2.push(v);
    console.log('tee', r1, r2);

    const enc = ReadableStream.from(['héllo', ' wörld']).pipeThrough(new TextEncoderStream()).pipeThrough(new TextDecoderStream());
    let text = '';
    for await (const s of enc) text += s;
    console.log('text', text);

    const bytes = new ReadableStream({
        type: 'bytes',
        start(c) { c.enqueue(new Uint8Array([1, 2, 3, 4, 5])); c.close(); },
    });
    const reader = bytes.getReader({ mode: 'byob' });
    const a = await reader.read(new Uint8Array(2));
    const b = await reader.read(new Uint8Array(8));
    const c = await reader.read(new Uint8Array(8));
    console.log('byob', a.value, b.value, c.done);

    const err = new ReadableStream({ pull(c) { c.error(new Error('bad')); } });
    try { await err.getReader().read(); } catch (e) { console.log('errored', e.message); }

    const w = new WritableStream({ write() { return new Promise((r) => setTimeout(r, 5)); } }, { highWaterMark: 2 });
    const writer = w.getWriter();
    console.log('desired', writer.desiredSize);
    writer.write(1); writer.write(2);
    console.log('desired after 2', writer.desiredSize);
    await writer.ready;
    await writer.close();
    console.log('closed');

    const ac = new AbortController();
    const slow = new ReadableStream({ pull(c) { return new Promise((r) => setTimeout(() => { try { c.enqueue(1); } catch {} r(); }, 2)); } });
    const p = slow.pipeTo(new WritableStream(), { signal: ac.signal });
    setTimeout(() => ac.abort(), 10);
    try { await p; } catch (e) { console.log('aborted', e.name); }
    console.log('locked', rs.locked, new ReadableStream().locked);
}
main();
