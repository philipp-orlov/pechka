// `next()` of an async generator whose result is awaited at once (`for await`, `await g.next()`, `yield*`): the generator
// goes on in place while no other job waits. What the program can see, and in which order, stays the language's.
const log = [];
const say = (...a) => log.push(a.join(' '));
const flush = (name) => { console.log(name + ': ' + log.join(', ')); log.length = 0; };
const tick = (name, n) => { let p = Promise.resolve(); for (let i = 0; i < n; i++) p = p.then(() => say(name + i)); return p; };

async function* count(n) { for (let i = 0; i < n; i++) yield i; }
async function* through(n) { const r = yield* count(n); say('inner returned', r); return 'end'; }
async function* waits(n) { for (let i = 0; i < n; i++) { say('a' + i); await null; say('b' + i); yield i; say('c' + i); } }

// Enough rounds for compiled code.
let sum = 0;
for (let r = 0; r < 30; r++) for await (const x of count(500)) sum += x;
for (let r = 0; r < 30; r++) for await (const x of through(200)) sum += x;
log.length = 0;
console.log(sum);

// Other jobs between.
async function order(name, make) {
  const t = tick('t', 14);
  for await (const x of make()) say('x' + x);
  say('done');
  await t;
  flush(name);
}
for (let r = 0; r < 3; r++) await order('count', () => count(3));
await order('through', () => through(3));
await order('waits', () => waits(2));

// Jobs that the generator queues itself.
async function* queues() { for (let i = 0; i < 3; i++) { queueMicrotask(() => say('m' + i)); yield i; say('after' + i); } }
for await (const x of queues()) { say('got' + x); queueMicrotask(() => say('n' + x)); }
await tick('z', 3);
flush('queues');

// Promises, thenables and rejections as values.
async function* values() {
  yield Promise.resolve('p');
  yield { then(f) { say('then'); f('thenable'); } };
  yield new Promise((f) => setTimeout(f, 1, 'late'));
  try { yield Promise.reject(new Error('no')); } catch (e) { say('caught ' + e.message); }
  yield { value: 1, done: true }.value;
  throw new RangeError('out');
}
try { for await (const x of values()) say('v' + x); } catch (e) { say(e.name, e.message); }
flush('values');

// Requests that are not awaited one by one, and a generator that asks itself.
{
  const g = waits(3);
  const all = [g.next(), g.next(), g.return('r'), g.next()];
  say('asked');
  say(JSON.stringify(await Promise.all(all)));
  flush('batch');
  let self;
  async function* own() { const p = self.next(); say('own'); yield 1; say(JSON.stringify(await p)); yield 2; yield 3; }
  self = own();
  say(JSON.stringify(await self.next()));
  say(JSON.stringify(await Promise.race([self.next(), new Promise((f) => setTimeout(f, 5, 'stuck'))])));
  flush('own');
  const h = count(3);
  say(JSON.stringify(await Promise.all(Array.from({ length: 2 }, () => h.next()))), JSON.stringify(await Reflect.apply(h.next, h, [])));
  say(JSON.stringify(await h.next()), JSON.stringify(await h.next()));
  flush('indirect');
}

// What `next(v)` sends, the return value, leaving early, `throw`.
async function* echo() { let got = 'first'; try { for (;;) got = yield got; } catch (e) { say('threw ' + e); return 'over'; } finally { say('finally'); } }
{
  const g = echo();
  say((await g.next('lost')).value, (await g.next(1)).value, (await g.next(Promise.resolve(2))).value.constructor.name);
  say(JSON.stringify(await g.throw('T')), JSON.stringify(await g.next()));
  for await (const x of echo()) { say(x); break; }
  async function* outer() { try { yield* echo(); } finally { say('outer finally'); } }
  const o = outer();
  say((await o.next()).value, (await o.next('in')).value, JSON.stringify(await o.throw('U')), JSON.stringify(await o.next()));
  flush('echo');
}

// The result object is a fresh one, and `then` on Object.prototype is seen.
{
  const g = count(3);
  const a = await g.next(), b = await g.next();
  say(a !== b, Object.keys(a), Object.getPrototypeOf(a) === Object.prototype);
  let seen = 0;
  Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { seen++; return undefined; } });
  const c = await g.next();
  delete Object.prototype.then;
  say(c.value, seen);
  flush('result');
}

// A `next` that is replaced, and an unhandled wait.
{
  const g = count(2), next = g.next;
  g.next = function (...a) { say('mine'); return next.apply(this, a); };
  for await (const x of g) say(x);
  flush('replaced');
}
