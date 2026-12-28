// A function or a global with a vector in its type is there for other modules; JavaScript gets a TypeError.
const leb = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const str = (s) => [...leb(s.length), ...Buffer.from(s)];
const section = (id, items) => { const body = [...leb(items.length), ...items.flat()]; return [id, ...leb(body.length), ...body]; };
const code = (c) => { const body = [0, ...c, 0x0b]; return [...leb(body.length), ...body]; };
const I = 0x7f, V = 0x7b;
const make = (sections, imports) => new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()])), imports).exports;
const name = (f) => { try { return f(); } catch (e) { return e.name; } };
const types = section(1, [[0x60, 1, V, 0], [0x60, 0, 1, V], [0x60, 1, I, 1, I], [0x60, 0, 0], [0x60, 1, I, 1, V]]);
const a = make([types,
    section(3, [[0], [1], [2], [4]]),
    section(6, [[V, 1, 0xfd, 12, ...new Array(16).fill(7), 0x0b]]),
    section(7, [[...str('take'), 0, 0], [...str('give'), 0, 1], [...str('sum'), 0, 2], [...str('splat'), 0, 3], [...str('g'), 3, 0]]),
    section(10, [code([0x20, 0, 0x24, 0]), code([0x23, 0]),
        code([0x20, 0, 0xfd, 17, 0x23, 0, 0xfd, 0xae, 1, 0xfd, 27, 2]), code([0x20, 0, 0xfd, 17])])]);
console.log(name(() => a.take(1)), name(() => a.give()), a.sum(5), name(() => a.splat(1)));
console.log(name(() => a.g.value), name(() => { a.g.value = 1; }), name(() => new WebAssembly.Global({ value: 'v128' })));
// Another module calls them and has the global, and a host function cannot give a vector.
const b = make([types,
    section(2, [[...str('m'), ...str('splat'), 0, 4], [...str('m'), ...str('take'), 0, 0], [...str('m'), ...str('g'), 3, V, 1], [...str('m'), ...str('host'), 0, 1]]),
    section(3, [[2], [3]]),
    section(7, [[...str('put'), 0, 3], [...str('host'), 0, 4]]),
    section(10, [code([0x20, 0, 0x10, 0, 0x10, 1, 0x23, 0, 0xfd, 27, 3]), code([0x10, 2, 0x1a])])], { m: { ...a, host: () => 1 } });
console.log(b.put(9), a.sum(5), name(() => b.host()));
