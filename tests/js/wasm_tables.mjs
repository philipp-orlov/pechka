// An export that calls through a table, from hot code: the short way while the table has what the module put there, the
// general one once a function that leaves the module is in it.
const leb = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const str = (s) => [...leb(s.length), ...Buffer.from(s)];
const section = (id, items) => { const body = [...leb(items.length), ...items.flat()]; return [id, ...leb(body.length), ...body]; };
const code = (c) => { const body = [0, ...c, 0x0b]; return [...leb(body.length), ...body]; };
const I = 0x7f;
const wasm = new WebAssembly.Module(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [[0x60, 1, I, 1, I], [0x60, 2, I, I, 1, I]]),
    ...section(2, [[...str('m'), ...str('host'), 0, 0]]),
    ...section(3, [[0], [0], [1], [0]]),
    ...section(4, [[0x70, 0, 4]]),
    ...section(7, [[...str('call'), 0, 3], [...str('out'), 0, 4], [...str('one'), 0, 1], [...str('table'), 1, 0]]),
    ...section(9, [[0, 0x41, 1, 0x0b, 2, 1, 2]]),
    ...section(10, [code([0x20, 0, 0x41, 1, 0x6a]), code([0x20, 0, 0x41, 3, 0x6c]),
        code([0x20, 0, 0x20, 1, 0x11, 0, 0]), code([0x20, 0, 0x10, 0])])]));
const make = (host) => new WebAssembly.Instance(wasm, { m: { host } }).exports;
const run = (f, n, at) => { let s = 0; for (let i = 0; i < n; i++) s = (s + f(i, 1 + (i & at))) | 0; return s; };
{
    const a = make(() => 0);
    console.log(run(a.call, 10, 1), run(a.call, 100000, 1));
    for (const bad of [0, 3, 4, -1]) try { a.call(1, bad); } catch (e) { console.log(e.name, a.call(5, 2)); }
    let made = 0;
    const b = make((x) => { made++; return { valueOf: () => [x, x].length + a.one(x) }; });
    a.table.set(2, b.out);  // from now on the function runs JavaScript
    console.log(run(a.call, 1000, 1), made, run(a.call, 100000, 1), made);
    a.table.set(2, null);
    try { run(a.call, 10, 1); } catch (e) { console.log(e.name, run(a.call, 100000, 0)); }
}
{
    // The table changes while the loop that calls through it runs, by a function in it.
    const a = make(() => 0), log = [];
    const b = make((x) => { if (x % 4096 === 0) log.push(x); if (x === 50000) a.table.set(3, a.one); return x; });
    a.table.set(3, b.out);
    const f = (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + a.call(i, 3)) | 0; return s; };
    console.log(f(100000), log.length, a.table.grow(1), a.call(7, 3));
}
{
    const a = make(() => 0), f = (n) => { let s = 0; for (let i = 0; i < n; i++) { if (i === 60000) a.table.set(1, late.out); s = (s + a.call(i, 1)) | 0; } return s; };
    let seen = 0;
    const late = make((x) => { seen++; return String(x); });
    console.log(f(100000), seen);
}
