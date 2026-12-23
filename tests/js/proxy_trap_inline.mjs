// The `get` trap of a proxy, run in place by the optimizing compiler: what it must still see when things change in a hot loop.
const say = (...a) => console.log(...a);
const N = 60000;
const attempt = f => { try { return f(); } catch (e) { return e.constructor.name + ": " + e.message.slice(0, 40); } };

function plain(p, n) { let s = 0; for (let i = 0; i < n; i++) s += p.a; return s; }
const target = { a: 1, b: 2 };
const handler = { get(t, k) { return t[k]; } };
const p = new Proxy(target, handler);
say("plain", plain(p, N));
target.a = 3;
say("target changed", plain(p, N));
handler.get = (t, k, r) => (r === p ? 10 : 20);
say("trap changed", plain(p, N), plain(Object.create(p), 10));
delete handler.get;
say("trap removed", plain(p, N));
say("not a proxy", plain({ a: 7 }, 10), plain(5, 3));

// `this` is the handler; the arguments are the target, the name and the receiver.
const seen = new Set();
const h2 = { tag: "h2", get(...args) { seen.add([this.tag, args.length, args[0] === t2, args[1], args[2] === p2].join()); return 1; } };
const t2 = {}, p2 = new Proxy(t2, h2);
say("arguments", plain(p2, N), [...seen]);

// The rules on the answer, broken only late in a hot loop.
function rule(p, n, at, act) { let s = 0; for (let i = 0; i < n; i++) { if (i === at) act(); s += p.a; } return s; }
const t3 = { a: 1 };
const p3 = new Proxy(t3, { get() { return 5; } });
say("read-only", attempt(() => rule(p3, N, N - 10, () => Object.defineProperty(t3, "a", { value: 1, writable: false, configurable: false }))));
say("read-only again", attempt(() => plain(p3, 3)));
const t4 = { a: 1 };
const p4 = new Proxy(t4, { get() { return 5; } });
say("no getter", attempt(() => rule(p4, N, N - 10, () => Object.defineProperty(t4, "a", { get: undefined, set() {}, configurable: false }))));
const t5 = Object.freeze({ a: 5 });
say("same value", plain(new Proxy(t5, { get() { return 5; } }), N));

// Revoked, thrown from, and a trap that changes what is read next.
const r = Proxy.revocable({ a: 2 }, { get(t, k) { return t[k]; } });
say("revoked", attempt(() => rule(r.proxy, N, N - 5, () => r.revoke())));
let left = N;
const p6 = new Proxy({ a: 1 }, { get(t, k) { if (--left === 0) throw new RangeError("stop " + k); return t[k]; } });
say("throws", attempt(() => plain(p6, N * 2)), left);
let once = 0;
const h7 = { get(t, k) { if (++once === N - 3) h7.get = () => 100; return t[k]; } };
say("replaces itself", plain(new Proxy({ a: 1 }, h7), N));

// Several proxies and several traps at one read; closures over different variables; a proxy of a proxy.
const make = c => new Proxy({ a: c }, { get(t, k) { return t[k] + c; } });
const many = [make(1), make(2), make(3)];
let sum = 0;
for (let i = 0; i < N; i++) sum += plain(many[i % 3], 1);
say("several", sum);
say("nested", plain(new Proxy(p, { get(t, k) { return t[k] * 2; } }), N));
// Objects made by the trap, and a result that is an object.
const boxes = new Proxy({}, { get(t, k) { return { k }; } });
let len = 0;
for (let i = 0; i < N; i++) len += boxes.name.k.length;
say("objects", len);
// The register read is also the one written.
let walk = new Proxy({ n: 1 }, { get(t, k) { return k === "next" ? walk0 : t[k]; } });
const walk0 = walk;
let hops = 0;
for (let i = 0; i < N; i++) { walk = walk.next; hops += walk.n; }
say("chain", hops);
