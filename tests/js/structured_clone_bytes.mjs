// structuredClone of typed arrays, ArrayBuffers and regular expressions, alone and among plain data.
const show = (v) => Object.prototype.toString.call(v).slice(8, -1);
for (const T of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float16Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
    const big = T === BigInt64Array || T === BigUint64Array, a = T.from([1, 2, 3], (x) => (big ? BigInt(x) : x)), b = structuredClone(a);
    console.log(show(b), b.constructor === T, b !== a, b.buffer !== a.buffer, String(b), b.byteLength);
}
{
    const buffer = new ArrayBuffer(16), all = new Uint8Array(buffer), part = new Uint16Array(buffer, 4, 3), view = new DataView(buffer, 2, 6);
    all.forEach((_, i) => { all[i] = i; });
    const c = structuredClone({ buffer, all, part, view, again: part });
    console.log(c.all.buffer === c.buffer, c.part.buffer === c.buffer, c.view.buffer === c.buffer, c.again === c.part, c.part.byteOffset, String(c.part), c.view.byteOffset, c.view.getUint8(0));
    c.all[4] = 99;
    console.log(c.part[0], part[0]);
    // A view copies all of its buffer.
    const alone = structuredClone(part);
    console.log(alone.buffer.byteLength, alone.byteOffset, alone.length);
}
{
    const r = /a(.)c/giu;
    r.lastIndex = 3;
    r.more = 1;
    const c = structuredClone([r, r, { r }]);
    console.log(c[0].source, c[0].flags, c[0].lastIndex, c[0].more, c[0] === c[1], c[0] === c[2].r, c[0] !== r, c[0].test('xabc'));
}
class Mine extends Uint8Array {}
{
    const m = new Mine([1, 2]), n = new Uint8Array(3);
    n.extra = 1;
    console.log(structuredClone(m).constructor.name, String(structuredClone(m)), structuredClone(n).extra);
}
{
    const moved = new ArrayBuffer(4), view = new Uint8Array(moved);
    structuredClone(moved, { transfer: [moved] });
    for (const x of [moved, view]) try { structuredClone(x); console.log('no error'); } catch (e) { console.log(e.name); }
    const shared = new SharedArrayBuffer(4), c = structuredClone(shared);
    new Uint8Array(shared)[1] = 7;
    console.log(show(c), new Uint8Array(c)[1]);
    const grows = new ArrayBuffer(4, { maxByteLength: 8 }), g = structuredClone(grows);
    console.log(g.resizable, g.maxByteLength, g.byteLength);
    console.log(structuredClone(new Uint8Array(0)).length, structuredClone(new ArrayBuffer(0)).byteLength);
}
{
    // Sizes on both sides of what an array has in itself.
    let bad = 0;
    for (let n = 0; n < 300; n++) { const a = Uint8Array.from({ length: n }, (_, i) => i), b = structuredClone([a])[0]; if (b.length !== n || Buffer.compare(a, b)) bad++; }
    console.log('bad', bad);
}
for (const [value, options] of [[1], [undefined], [null], ['s'], [1n], [1, {}], [{ a: 1 }, {}], [{ a: 1 }, { transfer: [] }], [{ a: 1 }, undefined], [{ a: 1 }, null]]) console.log(structuredClone(value, options));
for (const f of [() => structuredClone(), () => structuredClone(Symbol('s')), () => structuredClone(() => 1), () => structuredClone({ f() {} })]) try { f(); console.log('no error'); } catch (e) { console.log(e.name); }
