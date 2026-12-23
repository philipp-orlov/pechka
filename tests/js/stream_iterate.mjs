// `for await` over node:stream's Readable: the values, the order of the events, errors, early exits and calls of the
// iterator's methods by hand.
import { Readable, PassThrough, Duplex } from 'node:stream';

const log = (...a) => console.log(...a);
const names = ['readable', 'data', 'end', 'close', 'error', 'pause', 'resume'];
function watch(s, which = ['end', 'close', 'error']) {
    const seen = [];
    for (const n of which) s.on(n, (x) => seen.push(n === 'error' ? 'error ' + x.message : n));
    return seen;
}
const later = () => new Promise((r) => setTimeout(r, 5));
async function read(s, f = () => {}) {
    const out = [];
    try { for await (const c of s) { out.push(String(c)); if (await f(c, out) === 'break') break; } } catch (e) { out.push(`threw ${e.code || e.message}`); }
    return out;
}
const of = (...chunks) => { const s = new Readable({ read() {} }); for (const c of chunks) s.push(c); return s; };

{ const s = of(null), seen = watch(s); const got = await read(s); log('empty', got, seen, s.destroyed, s.readableEnded); }
{ const s = of('a', 'b', null), seen = watch(s); const got = await read(s); log('there', got, seen, s.destroyed); }
{ const s = new Readable({ objectMode: true, read() { this.n = (this.n || 0) + 1; this.push(this.n > 3 ? null : { toString: () => 'o' + this.n }); } }); const seen = watch(s); log('objects', await read(s), seen); }
{ const s = of(), seen = watch(s); setTimeout(() => s.push('x'), 1); setTimeout(() => s.push('y'), 3); setTimeout(() => s.push(null), 5); log('slow', await read(s), seen); }
{ const s = of(), seen = watch(s); setTimeout(() => s.destroy(new Error('bad')), 1); log('error', await read(s), seen, s.errored?.message); }
{ const s = of('x'); setTimeout(() => s.destroy(new Error('bad')), 1); log('error, no listener', await read(s), s.destroyed); }
{ const s = of('x'), seen = watch(s); setTimeout(() => s.destroy(), 1); log('premature', await read(s), seen); }
{ const s = of('x', 'y'), seen = watch(s); log('break', await read(s, () => 'break'), s.destroyed); await later(); log(seen, s.listenerCount('readable')); }
{ const s = of('x'), seen = watch(s); log('throw', await read(s, () => { throw new Error('mine'); }), s.destroyed); await later(); log(seen); }
{ const s = of('x', null); await read(s); log('again', await read(s)); }
{ const s = of('x'); s.destroy(); await later(); log('destroyed before', await read(s)); }
{ const s = of('x'); s.on('error', () => {}); s.destroy(new Error('before')); log('errored before', await read(s)); await later(); log('errored long before', await read(s)); }
{ const s = new Readable({ read() { throw new Error('in read'); } }); log('read throws', await read(s)); }
{ const s = new Readable({ autoDestroy: false, read() {} }), seen = watch(s); s.push('a'); s.push(null); log('no autoDestroy', await read(s), s.destroyed); await later(); log(seen); }
{ const s = new Readable({ emitClose: false, read() {} }), seen = watch(s); s.push('a'); s.push(null); log('no emitClose', await read(s), seen, s.destroyed); }
{ const s = new Readable({ encoding: 'utf8', read() {} }); s.push(Buffer.from([0xe2, 0x82])); setTimeout(() => { s.push(Buffer.from([0xac])); s.push(null); }, 1); log('encoding', await read(s)); }
{ const s = new PassThrough(), seen = watch(s, ['finish', 'end', 'close']); s.write('p'); s.end('q'); log('duplex', await read(s), seen); }
{ const s = new Duplex({ read() { this.push(null); }, write(c, e, cb) { cb(); } }); log('duplex, other side open', await Promise.race([read(s), later().then(() => 'waits')]), s.destroyed); }
{ const s = of('a', 'b', null), seen = watch(s, names.filter((n) => n !== 'data' && n !== 'readable')); log('events', await read(s), seen); }
{ const s = of('a', null), data = []; s.on('data', (c) => data.push(String(c))); log('with data listener', await read(s), data); }
{ const s = of('a', 'b', null); const it = s[Symbol.asyncIterator](); log(it[Symbol.asyncIterator]() === it, typeof it.next, typeof it.return, typeof it.throw, Object.prototype.toString.call(it)); const p = [it.next(), it.next(), it.next(), it.next()]; for (const r of await Promise.all(p)) log(r.value === undefined ? r : { ...r, value: String(r.value) }); }
{ const s = of('a', 'b'); const it = s[Symbol.asyncIterator](); log(String((await it.next()).value), await it.return('r'), await it.next(), s.destroyed); }
{ const s = of('a', 'b'); const it = s[Symbol.asyncIterator](); await it.next(); log(await it.throw(new Error('t')).catch((e) => 'rejected ' + e.message), s.destroyed, await it.next()); }
{ const s = of('a'); const it = s[Symbol.asyncIterator](); log('return first', await it.return(5), s.destroyed, s.listenerCount('readable')); await later(); log(s.destroyed); }
{ const s = of('a', 'b', null); const it = s.iterator({ destroyOnReturn: false }); await it.next(); await it.return(); log('kept', s.destroyed, s.listenerCount('readable'), s.listenerCount('error')); await later(); log(await read(s)); }
{ const s = of('a'); const it = s[Symbol.asyncIterator](); await it.next(); const p = it.next(), q = it.next(); s.push('late'); s.push(null); log('two wait', String((await p).value), await q); }
{ const s = of('a'); const it = s[Symbol.asyncIterator](); await it.next(); const p = it.next(), q = it.next(); s.destroy(new Error('gone')); log('two wait, error', await p.catch((e) => e.message), await q); }
{ const order = []; const s = of('a', null); s.on('end', () => order.push('end')); s.on('close', () => order.push('close')); process.nextTick(() => order.push('tick')); for await (const c of s) order.push(String(c)); order.push('after'); log('order', order.join(' ')); }
{ const order = []; const s = new Readable({ read() {}, destroy(e, cb) { order.push('destroy'); setTimeout(() => { order.push('destroyed'); cb(e); }, 2); } }); s.push(null); for await (const c of s); order.push('after'); log('slow destroy', order.join(' ')); }
{ class E extends Readable { emit(n, ...a) { (this.names ||= []).push(n); return super.emit(n, ...a); } _read() { this.push(null); } } const s = new E(); await read(s); log('own emit', s.names.filter((n) => n === 'end' || n === 'close')); }
{ const s = of('a', null); log(await s.map((c) => c + '!').toArray(), await of('q', null).toArray().then((a) => a.map(String))); }
process.on('exit', () => log('exit'));
