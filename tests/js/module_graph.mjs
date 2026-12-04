// Bun.ModuleGraph: a graph loads its own instances of the modules; globals, run, current, onError, dispose.
const t = async (label, f) => { try { const v = await f(); console.log(label, '=>', v); } catch (e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message.replace(process.cwd(), '<cwd>').replace('<cwd>\\', '<cwd>/')); } };
const G = Bun.ModuleGraph;
const D = './fixtures/module_graph/';
console.log(G.name, G.length, Object.prototype.toString.call(new G()), Bun.inspect(G));
for (const k of ['import', 'dispose', 'run', Symbol.dispose]) { const d = Object.getOwnPropertyDescriptor(G.prototype, k); console.log(String(k), typeof d.value, d.value.name, d.value.length, d.writable, d.enumerable, d.configurable); }
{ const d = Object.getOwnPropertyDescriptor(G, 'current'); console.log(typeof d.get, d.get.name, d.set, d.enumerable, d.configurable, Object.getOwnPropertyDescriptor(G.prototype, Symbol.toStringTag)); }
await t('current', () => G.current);
const g = new G();
console.log(Object.getOwnPropertyNames(g), g);
globalThis.marker = 1;
await t('import a', async () => { const m = await g.import(D + 'a.mjs'); return [Object.keys(m), m.a, m.inc()]; });
await t('import a again', async () => { const m = await g.import(D + 'a.mjs'); return [m.count]; });
await t('host import a', async () => { const m = await import(D + 'a.mjs'); return [m.count, globalThis.loads]; });
const g2 = new G();
await t('g2 import a', async () => { const m = await g2.import(D + 'a.mjs'); return [m.count, globalThis.loads]; });
await t('import cjs', async () => { const m = await g.import(D + 'b.cjs'); return [m.b, m.g, m.default]; });
await t('import builtin', async () => { const m = await g.import('node:path'); return typeof m.join; });
await t('import missing', () => g.import('./nope.mjs'));
await t('import()', () => g.import());
await t('import(1)', () => g.import(1));
await t('import abs', async () => Object.keys(await g.import(import.meta.dir + '/fixtures/module_graph/a.mjs')));
await t('import url', async () => Object.keys(await g.import(new URL(D + 'a.mjs', import.meta.url))));
await t('run()', () => g.run());
await t('run(1)', () => g.run(1));
await t('run fn', () => g.run(() => 42));
await t('run fn args', () => g.run((a, b) => [a, b, G.current === g], 1, 2));
await t('run async', () => g.run(async () => { await 1; return G.current === g; }));
await t('run timer', () => g.run(() => new Promise((r) => setTimeout(() => r(G.current === g), 1))));
await t('current after', () => G.current);
await t('run import inside', () => g.run(async () => { const m = await import(D + 'a.mjs'); return [m.count, globalThis.loads]; }));
await t('run throw', () => g.run(() => { throw new RangeError('x'); }));
await t('run this', () => g.run(function () { return this === undefined; }));
await t('nested current', () => g.run(() => g2.run(() => G.current === g2)));
await t('graph of module', async () => { const m = await g.import(D + 'cur.mjs'); return [m.now === g, m.c() === g, m.c() === undefined]; });
await t('dispose', () => g.dispose());
await t('dispose2', () => g.dispose());
await t('import after dispose', () => g.import(D + 'a.mjs'));
await t('run after dispose', () => g.run(() => 1));
await t('symdispose', () => g2[Symbol.dispose]());
await t('call', () => G.prototype.import.call({}, D + 'a.mjs'));
await t('call run', () => G.prototype.run.call({}, () => 1));
await t('opts', () => [new G(1)]);
await t('opts str', () => [new G('x')]);
await t('opts null', () => [new G(null)]);
await t('globals bad', () => new G({ globals: 1 }));
await t('globals null', () => new G({ globals: null }));
await t('onError bad', () => new G({ onError: 1 }));
{ const got = []; new G(new Proxy({}, { get(t, k) { got.push(String(k)); return undefined; } })); console.log(got); }

// globals: names in the scope of the graph's modules, not properties of the global object
globalThis.G0 = globalThis;
const gg = new G({ globals: { extra: 7 } });
await t('g1', async () => { const m = await gg.import(D + 'g1.mjs'); return [m.seen, m.g === globalThis, m.later(), typeof globalThis.extra, globalThis.fromGraph, Object.keys(m.g).includes('extra')]; });
await t('g2', async () => { const m = await gg.import(D + 'g2.mjs'); const host = await import(D + 'g1.mjs'); return [m.seen, m.d, m.dyn.seen === m.seen, host.seen === m.seen, host.seen, m.m, m.u]; });
await t('dep2 host', async () => [(await import(D + 'dep2.cjs')).default, globalThis.dep2]);
const g3 = new G({ globals: { console: { log() {} }, extra: 1 } });
await t('override console', async () => (await g3.import(D + 'c.mjs')).k);

// onError: an error nothing caught, in what the graph's code started
await t('bad', () => gg.import(D + 'bad.mjs'));
const errs = [];
const ge = new G({ onError(...a) { errs.push(['onError', a.length, String(a[0] && a[0].message || a[0]), a[1], this === ge]); } });
await t('bad2', () => ge.import(D + 'bad.mjs'));
await t('late', async () => { const m = await ge.import(D + 'late.mjs'); await Bun.sleep(20); return [m.x, errs]; });
await t('run err', async () => { ge.run(() => { setTimeout(() => { throw new Error('in run'); }, 1); }); await Bun.sleep(20); return errs.length; });
process.on('uncaughtException', (e) => console.log('process uncaught', e.message));
const gt = new G({ onError(e) { throw new Error('from handler'); } });
gt.run(() => { setTimeout(() => { throw new Error('x2'); }, 1); }); await Bun.sleep(20);
const gn = new G();
gn.run(() => { setTimeout(() => { throw new Error('x3'); }, 1); }); await Bun.sleep(20);
console.log('done');
