// The traps of a handler are remembered after their first use: each change of the handler must be seen.
const N = 5000;
const log = (name, ...v) => console.log(name + ':', ...v);
const attempt = f => { try { return f(); } catch (e) { return e.constructor.name; } };

{   // a trap replaced, removed and brought back, for each kind of operation
    const target = { a: 1 }, handler = {
        set(t, k, v) { t[k] = v; return true; },
        has(t, k) { return k === 'x' || k in t; },
        deleteProperty(t, k) { return delete t[k]; },
    };
    const p = new Proxy(target, handler);
    const run = () => { let n = 0; for (let i = 0; i < N; i++) { p.a = i; if ('x' in p) n++; if ('q' in p) n++; delete p.zz; } return n + ' ' + target.a; };
    log('first', run());
    const { set, has } = handler;
    handler.set = (t, k, v) => { t[k] = -v; return true; };
    handler.has = () => true;
    log('replaced', run());
    delete handler.set; delete handler.has;
    log('removed', run());
    handler.set = set; handler.has = has;
    log('back', run());
    handler.set = undefined; handler.has = null;
    log('nullish', run());
    handler.set = 5; handler.has = {};
    log('no function', attempt(() => { p.a = 1; }), attempt(() => 'a' in p));
}
{   // traps on the handler's prototype, and one that comes to hide it
    const base = { set(t, k, v) { t[k] = v + 1; return true; } };
    const handler = Object.create(base), target = {}, p = new Proxy(target, handler);
    for (let i = 0; i < N; i++) p.a = i;
    log('inherited', target.a);
    base.set = (t, k, v) => { t[k] = v + 2; return true; };
    for (let i = 0; i < N; i++) p.a = i;
    log('prototype changed', target.a);
    handler.set = (t, k, v) => { t[k] = v + 3; return true; };
    for (let i = 0; i < N; i++) p.a = i;
    log('hidden', target.a);
    delete handler.set; Object.setPrototypeOf(handler, null);
    for (let i = 0; i < N; i++) p.a = i;
    log('none', target.a);
}
{   // a trap that is a getter, and a handler that is a proxy: asked each time
    let asked = 0;
    const target = {}, p = new Proxy(target, { get set() { asked++; return (t, k, v) => { t[k] = v; return true; }; } });
    for (let i = 0; i < N; i++) p.a = i;
    log('getter', asked, target.a);
    const names = new Map();
    const q = new Proxy({ a: 1 }, new Proxy({}, { get(t, k) { names.set(k, (names.get(k) ?? 0) + 1); } }));
    for (let i = 0; i < N; i++) { q.a = i; 'a' in q; }
    log('handler is a proxy', [...names].join(' '));
}
{   // what the target forbids, after many answers that were right
    const target = { a: 1 }, p = new Proxy(target, { set: () => true, has: () => false });
    for (let i = 0; i < N; i++) { p.a = i; 'a' in p; }
    log('free', target.a, 'a' in p);
    Object.defineProperty(target, 'a', { writable: false, configurable: false });
    log('fixed', attempt(() => { p.a = 2; }), attempt(() => { p.a = 1; return 'same value'; }), attempt(() => 'a' in p));
}
{   // refused, revoked, a function as the target
    const refuses = new Proxy({}, { set: () => false });
    let n = 0; for (let i = 0; i < N; i++) if (attempt(() => { refuses.a = 1; }) === 'TypeError') n++;
    log('refused', n, Reflect.set(refuses, 'a', 1));
    const { proxy, revoke } = Proxy.revocable({}, { set: () => true, has: () => true });
    for (let i = 0; i < N; i++) { proxy.a = 1; 'a' in proxy; }
    revoke();
    log('revoked', attempt(() => { proxy.a = 1; }), attempt(() => 'a' in proxy), typeof proxy);
    const seen = {}, f = new Proxy(function () {}, { set(t, k, v) { seen[k] = v; return true; }, has: (t, k) => k === 'b' });
    for (let i = 0; i < N; i++) f.b = i;
    log('function', seen.b, 'b' in f, 'c' in f, typeof f);
}
