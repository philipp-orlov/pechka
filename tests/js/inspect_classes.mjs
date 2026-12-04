// console.log of an instance: its own properties, then what its prototypes add (methods and accessors), as Bun.
class A { m() {} get g() { return 1; } static s() {} }
class B extends A { constructor() { super(); this.x = 1; } n() {} }
console.log(new A, new B);
console.log(new (class { constructor() { this.a = 1; } foo() {} }));
function F() { this.q = 1; }
F.prototype.pm = function () {};
F.prototype.val = 5;
console.log(new F);
console.log(Object.create({ inherited: 1, f() {} }));
const o = Object.create(new A);
o.own = 2;
console.log(o);
console.log(new Map([[1, new A]]), [new A], { a: new A });

class S { static st() {} #p = 1; [Symbol.iterator]() {} set only(v) {} get both() { return 1; } set both(v) {} get thrower() { throw new Error('x'); } }
class Deep3 { c() {} }
class Deep2 extends Deep3 { b() {} c() {} }
class Deep1 extends Deep2 { a() {} }
console.log(new S, new Deep1, [[new Deep1]]);
class Own { constructor() { this.m = 'own'; } m() {} }
console.log(new Own, { __proto__: null, a: 1 }, new (class Empty {}));
const proto = { get acc() { return 1; }, num: 1 };
Object.defineProperty(proto, 'hidden', { value: 1, enumerable: false });
console.log(Object.create(proto));
// Built-in classes keep their own form.
console.log(new (class extends Map { foo() {} }), new (class extends Array { bar() {} })(1, 2), new (class extends Set { ss() {} })([1]), new (class extends Date { d() {} })(0));

// Function names: an accessor's without "get ", a bound function's without one "bound ", none under a symbol.
function f() {}
const bound = f.bind(null);
const fns = { bound, twice: bound.bind(null), 'x-y': function () {}, async am() {}, *gen() {}, C: class {}, D: class Named {}, $a() {}, [Symbol.iterator]() {} };
console.log(bound, fns, (async () => {}), function* g() {});
class K { static get sg() { return 1; } }
console.log(K, Object.getOwnPropertyDescriptor(K, 'sg'));
