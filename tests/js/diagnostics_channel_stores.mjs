// node:diagnostics_channel: stores, scopes and what a traced call publishes. The expected results are those that
// Bun 1.5's tests state.
import dc from 'node:diagnostics_channel';
import { AsyncLocalStorage } from 'node:async_hooks';
const { channel, boundedChannel, tracingChannel } = dc;
let n = 0, wrong = 0;
const same = (name, got, want) => {
    n++;
    if (Bun.inspect(got) !== Bun.inspect(want)) { wrong++; console.log('WRONG', name, Bun.inspect(got), 'want', Bun.inspect(want)); }
};
const thrown = (fn) => { try { fn(); } catch (e) { return e; } };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

{
    const c = channel('during'), calls = [];
    const once = () => { calls.push('once'); c.unsubscribe(once); };
    const added = () => calls.push('added');
    const adds = () => { calls.push('adds'); c.subscribe(added); };
    for (const fn of [once, () => calls.push('second'), adds]) c.subscribe(fn);
    c.publish();
    same('publish', calls, ['once', 'second', 'adds']);
}
same('bad name', thrown(() => channel(null)).message.includes('"channel" argument must be one of type string or symbol'), true);
same('bad subscriber', thrown(() => dc.subscribe('x', null)).message.includes('"subscription" argument must be of type'), true);
{
    const c = channel('publish-throws'), store = new AsyncLocalStorage();
    c.bindStore(store);
    c.publish = () => { throw new Error('publish'); };
    same('publish throws', [thrown(() => c.runStores(1, () => {})).message, store.getStore()], ['publish', undefined]);
}
{
    const c = channel('dispose-throws'), left = new AsyncLocalStorage(), mine = new Error('mine'), other = new Error('store');
    c.bindStore(left);
    c.bindStore({ withScope: () => ({ [Symbol.dispose]() { throw other; } }) });
    const { errors } = thrown(() => c.runStores(1, () => { throw mine; }));
    same('both errors', [errors[0] === mine, errors[1] === other, left.getStore()], [true, true, undefined]);
}
{
    const c = channel('store-scope'), store = new AsyncLocalStorage();
    c.bindStore(store);
    const scope = c.withStoreScope('first');
    same('entered', store.getStore(), 'first');
    scope[Symbol.dispose]();
    store.run('second', () => { scope[Symbol.dispose](); same('disposed twice', store.getStore(), 'second'); });
}
for (const own of [false, true]) for (const outer of [undefined, 'outer']) {
    const als = new AsyncLocalStorage();
    // A store with no withScope(), and one with it.
    const store = own ? als : { getStore: () => als.getStore(), enterWith: (v) => als.enterWith(v) };
    const t = tracingChannel('seen-' + own + outer);
    t.start.bindStore(store, () => 'start');
    t.asyncStart.bindStore(store, () => 'asyncStart');
    if (outer) als.enterWith(outer);
    let seen;
    const see = () => seen.push(als.getStore() ?? undefined);
    const rows = [];
    for (const call of [
        () => t.start.runStores({}, see),
        () => t.traceSync(see),
        () => { thrown(() => t.traceSync(() => { see(); throw 1; })); },
        () => t.traceCallback((done) => { see(); done(); see(); }, 0, {}, undefined, see),
        () => t.tracePromise(async () => { see(); await nextTurn(); see(); }),
        () => boundedChannel(t).run({}, see),
        () => { const scope = t.start.withStoreScope({}); see(); scope[Symbol.dispose](); },
    ]) {
        seen = [];
        rows.push(seen);
        const result = call();
        see();
        await result;
    }
    same('stores ' + own + ' ' + outer, rows, [['start', outer], ['start', outer], ['start', outer], ['start', 'asyncStart', 'start', outer],
        ['start', outer, 'start'], ['start', outer], ['start', outer]]);
    als.disable();
}
{
    const b = boundedChannel('fresh'), contexts = [];
    b.subscribe({ start(context) { context.span = contexts.push(context); } });
    b.withScope()[Symbol.dispose]();
    b.withScope()[Symbol.dispose]();
    same('contexts', contexts, [{ span: 1 }, { span: 2 }]);
    let ends = 0;
    const r = boundedChannel('reentrant');
    r.subscribe({ end() { ends++; scope[Symbol.dispose](); } });
    const scope = r.withScope({});
    scope[Symbol.dispose]();
    same('ends', ends, 1);
    const e = thrown(() => boundedChannel({ start: channel('only') }));
    same('missing', [e.code, e.message], ['ERR_INVALID_ARG_TYPE', 'The "nameOrChannels.end" property must be an instance of Channel. Received undefined']);
    same('null', thrown(() => tracingChannel(null)).code, 'ERR_INVALID_ARG_TYPE');
}
const traced = (name) => {
    const tracing = tracingChannel(name), log = [];
    tracing.subscribe(Object.fromEntries(['start', 'end', 'asyncStart', 'asyncEnd', 'error'].map((event) => [event, () => log.push(event)])));
    return { tracing, log };
};
for (const context of [null, 5, 'text', Object.freeze({})]) {
    const { tracing } = traced('context-' + typeof context + context), mine = new Error('mine'), calls = [];
    const fail = () => { throw mine; };
    same('context', [tracing.traceSync(() => 1, context), thrown(() => tracing.traceSync(fail, context)) === mine,
        await tracing.tracePromise(async () => 1, context), await tracing.tracePromise(async () => fail(), context).catch((e) => e === mine)], [1, true, 1, true]);
    tracing.traceCallback((done) => done(null, 1), 0, context, undefined, (...a) => calls.push(a));
    same('callback', calls, [[null, 1]]);
}
for (const method of ['traceSync', 'tracePromise', 'traceCallback']) {
    const t = tracingChannel('end-throws-' + method), store = new AsyncLocalStorage(), fn = async () => {};
    t.start.bindStore(store, () => 'value');
    t.end.publish = () => { throw new Error('end'); };
    same(method, [thrown(() => (method === 'traceCallback' ? t.traceCallback(fn, 0, {}, undefined, fn) : t[method](fn))).message, store.getStore()], ['end', undefined]);
}
{
    const t = tracingChannel('late');
    let ends = 0;
    t.error.subscribe(() => {});
    t.traceSync(() => t.end.subscribe(() => ends++));
    same('no end without a start', ends, 0);
}
{
    const { tracing, log } = traced('thenable'), context = {};
    let reads = 0;
    const thenable = { get then() { reads++; return (resolve, reject) => { resolve(1); resolve(2); reject(3); }; } };
    same('thenable', [tracing.tracePromise(() => thenable, context) === thenable, reads, log, context], [true, 1, ['start', 'asyncStart', 'asyncEnd', 'end'], { result: 1 }]);
    const bad = traced('throwing-then');
    bad.tracing.tracePromise(() => ({ then() { throw new Error('then'); } }));
    same('a then() that throws', bad.log, ['start', 'error', 'asyncStart', 'asyncEnd', 'end']);
}
{
    // The promise of the function comes back, and is as handled as it was.
    const { tracing, log } = traced('same-promise'), promise = Promise.resolve(1), unhandled = [];
    same('same promise', tracing.tracePromise(() => promise) === promise, true);
    await promise;
    same('its events', log, ['start', 'end', 'asyncStart', 'asyncEnd']);
    process.on('unhandledRejection', (reason, p) => unhandled.push(p));
    const handled = Promise.reject(1);
    handled.catch(() => {});
    tracing.tracePromise(() => handled);
    const left = tracing.tracePromise(() => Promise.reject(1));
    await nextTurn();
    same('unhandled', [unhandled.length, unhandled[0] === left], [1, true]);
}
console.log(n, 'checks,', wrong, 'wrong');
