// The short ways of finally, catch, Promise.all and new Promise keep the order of jobs of the long ones.
const log = [];
const tick = (name, n) => { let p = Promise.resolve(); for (let i = 1; i <= n; i++) p = p.then(() => { log.push(name + i); }); return p; };
const note = (name) => [(v) => log.push(name + '=' + String(v)), (e) => log.push(name + '!' + String(e?.message ?? e))];
const show = async (title) => { await new Promise((r) => setTimeout(r, 0)); console.log(title, log.splice(0).join(' ')); };
const thenable = (v) => ({ then(f) { log.push('then'); f(v); } });
class Sub extends Promise {}
const makers = {
  resolved: () => Promise.resolve(1), rejected: () => Promise.reject(new Error('no')), pending: () => new Promise((r) => queueMicrotask(() => r(2))),
  late: () => new Promise((r, j) => queueMicrotask(() => j('late'))), sub: () => Sub.resolve(3), object: () => Promise.resolve({ a: 1, toString: () => 'obj' }),
};
const finals = {
  nothing: () => { }, value: () => 7, object: () => ({}), promise: () => Promise.resolve(8), slow: () => new Promise((r) => queueMicrotask(r)),
  throws: () => { throw new Error('f'); }, rejects: () => Promise.reject('r'), thenable: () => thenable(9), sub: () => Sub.resolve(1),
};
for (const [m, make] of Object.entries(makers))
  for (const [f, final] of Object.entries(finals)) {
    tick('t', 7);
    make().finally(final).then(...note('a')).then(() => log.push('end'));
    make().catch((e) => 'c' + (e?.message ?? e)).finally(final).catch(note('b')[1]).then(() => log.push('end2'));
    await show(m + '/' + f);
  }
const combos = {
  plain: () => [1, 'x', undefined], mixed: () => [1, Promise.resolve(2), new Promise((r) => queueMicrotask(() => r(3)))],
  rejects: () => [Promise.resolve(1), Promise.reject('e1'), Promise.reject('e2')], thenables: () => [thenable(1), 2, thenable(3)],
  bad: () => [thenable(1), Promise.reject('first'), { then(a, b) { b('second'); } }], subs: () => [Sub.resolve(1), Sub.reject('s')], empty: () => [],
  iterator: () => ({ *[Symbol.iterator]() { yield 1; yield Promise.resolve(2); throw new Error('it'); } }), none: () => 5,
};
const text = (v) => v instanceof AggregateError ? 'agg:' + v.errors.map((e) => e?.message ?? e) : JSON.stringify(v?.message ?? v);
for (const [c, make] of Object.entries(combos))
  for (const kind of ['all', 'allSettled', 'any', 'race'])
    for (const C of [Promise, Sub]) {
      tick('t', 6);
      const p = C[kind](make());
      p.then((v) => log.push('=' + text(v)), (e) => log.push('!' + text(e)));
      await show(c + '/' + kind + '/' + C.name + '/' + (p instanceof Sub));
    }
// Executors: how many parameters, which run twice, throw before and after, and what `arguments` holds.
const executors = [(r) => r(1), (r, j) => { j('x'); r(2); }, (r) => { r(3); throw 1; }, () => { throw 'early'; }, function () { arguments[0](arguments.length); },
  (...a) => a[0](a.length), (r, j, z) => r(typeof z), async (r) => { await 0; r(5); }, (r) => { r(thenable(6)); r(7); }, (r, j) => { r(Promise.reject(8)); j(9); }];
for (let k = 0; k < 400; k++) for (const e of executors) new Promise(e).then(() => { }, () => { });
for (const e of executors) { new Promise(e).then(...note('p')); await show('executor'); }
// A changed Promise.prototype.then and Promise.resolve are seen again.
const then = Promise.prototype.then, resolve = Promise.resolve;
Promise.prototype.then = function (...a) { log.push('T'); return then.apply(this, a); };
Promise.resolve(1).finally(() => 2); Promise.resolve(1).catch(() => 2); Promise.all([1, 2]);
await show('patched then');
Promise.prototype.then = then;
Promise.resolve = function (v) { log.push('R'); return resolve.call(this, v); };
Promise.all([1, Promise.resolve(2)]).finally(() => 3);
await show('patched resolve');
Promise.resolve = resolve;
Array.prototype.then = function (f) { log.push('arr'); f('from array'); };
Promise.all([1]).then(...note('q'));
await show('array then');
delete Array.prototype.then;
Promise.all([1]).then(...note('q'));
await show('array');
