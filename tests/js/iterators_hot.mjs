// `for...of` over a program's own iterators, cold and hot: order of calls, who closes the iterator and when, errors.
let seen = [];
const make = (n, o = {}) => ({
    [Symbol.iterator]() {
        let i = 0; seen.push('open');
        const it = {
            next() {
                if (arguments.length || this !== it) seen.push('bad call');
                if (o.throwAt === i) throw new Error('next ' + i);
                if (o.plainAt === i) return i;
                const at = i++;
                if (o.doneThrows === at) return { get done() { throw new Error('done ' + at); } };
                if (o.valueThrows === at) return { done: 0, get value() { throw new Error('value ' + at); } };
                return at < n ? { value: o.map ? o.map(at) : at, done: false } : { get value() { seen.push('value read'); }, done: 'yes' };
            },
            return(v) { seen.push('close' + arguments.length); if (o.closeThrows) throw new Error('close'); return o.closePlain ? 1 : {}; },
        };
        if (o.edit) o.edit(it);
        return it;
    },
});
const sum = (src, stop = -1, fail = -1) => { let s = 0; for (const x of src) { if (x === stop) break; if (x === fail) throw new Error('body ' + x); s += +x; } return s; };
const attempt = (f) => { seen = []; let r; try { r = f(); } catch (e) { r = `${e.name}: ${e.message}`; } return `${r} [${seen.join(' ')}]`; };
const cases = {
    plain: () => sum(make(20)), empty: () => sum(make(0)), stop: () => sum(make(20), 7), fail: () => sum(make(20), -1, 7),
    next: () => sum(make(20, { throwAt: 5 })), done: () => sum(make(20, { doneThrows: 5 })), value: () => sum(make(20, { valueThrows: 5 })),
    plainResult: () => sum(make(20, { plainAt: 4 })), closeThrows: () => sum(make(20, { closeThrows: 1 }), 7),
    closePlain: () => sum(make(20, { closePlain: 1 }), 7), failClose: () => sum(make(20, { closeThrows: 1 }), -1, 7),
    noNext: () => sum(make(3, { edit: (it) => { it.next = 5; } })), undef: () => sum(make(3, { edit: (it) => { it.next = undefined; } })),
    bound: () => sum(make(9, { edit: (it) => { it.next = it.next.bind(it); } })),
    proxy: () => sum({ [Symbol.iterator]: () => { let i = 0; return { next: new Proxy(() => ({ value: i, done: i++ > 5 }), {}) }; } }),
    replaced: () => { const src = make(9, { edit: (it) => { const own = it.next; it.next = function () { it.next = () => { throw 1; }; return own.call(this); }; } }); return sum(src); },
    noReturn: () => sum(make(9, { edit: (it) => { delete it.return; } }), 4),
    pairs: () => { let s = ''; for (const [k, v] of make(4, { map: (i) => [i, i * i] })) s += `${k}=${v};`; for (let [k, v = 'd'] of make(3, { map: (i) => new Set([i]) })) s += k + v; return s; },
    pairFail: () => { for (const [k, v] of make(4, { map: (i) => (i === 2 ? 5 : [i, i]) })) seen.push(k + v); },
    nested: () => { let s = 0; outer: for (const a of make(6)) for (const b of make(6)) { if (b === 3) continue outer; if (a === 4) break outer; s += a * b; } return s; },
    result: () => (() => { for (const x of make(9)) if (x === 3) return 'r' + x; })(),
    list: () => sum([1, 2, 3]) + sum('123') + sum(new Set([4, 5])) + sum(new Map([['', 1]]).values()) + sum((function* () { yield 1; yield* make(4); })()),
    keep: () => { const fs = []; for (const x of make(3)) fs.push(() => x); for (let x of make(2)) { x += 5; fs.push(() => x); } return fs.map((f) => f()).join(); },
    gen: () => [...(function* () { for (const x of make(5)) { const y = yield x; seen.push(String(y)); } })()].join(),
    genStop: () => { const g = (function* () { for (const x of make(5)) yield x; })(); g.next(); g.next(); return JSON.stringify(g.return(8)); },
    late: () => { const r = { value: 0, done: false }; let n = 0, s = 0; for (const x of { [Symbol.iterator]: () => ({ next() { r.value = n++; r.done = n > 5; return r; } }) }) { s += x; r.value = 99; } return s; },
};
const cold = Object.fromEntries(Object.entries(cases).map(([k, f]) => [k, attempt(f)]));
for (const [k, v] of Object.entries(cold)) console.log(k, v);
for (let i = 0; i < 3000; i++) sum(make(20));
for (let i = 0; i < 400; i++) for (const k in cases) if (attempt(cases[k]) !== cold[k]) throw new Error(`hot ${k}: ${attempt(cases[k])}`);
class Range { constructor(n) { this.n = n; this.i = 0; } [Symbol.iterator]() { return this; } next() { return this.i < this.n ? { value: this.i++, done: false } : { value: undefined, done: true }; } }
console.log(sum(new Range(300000)), sum(new Range(10)), sum([1, 2, 3]));
const later = async () => { let s = 0; for (const x of make(6)) s += await x; try { for (const x of make(6)) await Promise.reject(new Error('later ' + x)); } catch (e) { s += e.message; } return s; };
seen = []; for (let i = 0; i < 300; i++) await later(); seen = []; console.log(await later(), seen.join(' '));
