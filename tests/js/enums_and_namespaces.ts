// Enums and namespaces: merged with each other, with a class or a function; members that name members; exports that change.
class X { static s = 1 }
namespace X { export const d = 2; export interface O {} }
console.log(X.s, X.d, new X());

function f() { return f.v }
namespace f { export let v = 5 }
console.log(f(), typeof f);

enum E { A }
namespace E { export function p() { return E.A } }
console.log(E.p(), E[0]);

namespace S { export let c = 0; export function inc() { c++ } export const { x, y: [z] } = { x: 1, y: [2] } }
S.inc();
S.inc();
console.log(S.c, S.x, S.z);
S.c = 9;
S.inc();
console.log(S.c);

namespace A { export const a = 1 }
namespace A { export const b = A.a + 1 }
console.log(A.a, A.b);

enum F { None = 0, R = 1 << 0, W = 1 << 1, RW = R | W, All = ~(~0 << 4), X = F.RW + 1, Y }
console.log(F.RW, F[3], F.All, F.X, F.Y, F[5]);
enum T { A = "a", B = `${A}b`, C = A + "c" }
console.log(T, Object.keys(T).length);
enum D { "a-b", c = "x".length, "3d" = 7 }
console.log(D["a-b"], D.c, D[1], D["3d"], D[7]);
const q = 3;
enum G { A = q, B = A * 2 }
enum G { C = B + 1 }
console.log(JSON.stringify(G));
{ enum L { A = 1 } console.log(L.A) }
{ enum L { A = 2 } console.log(L.A) }

namespace O {
    const hidden = 1;
    export namespace I { export const v = hidden + 1 }
    export class K { static z = I.v }
    export enum E { Q = 3 }
    export import J = O.I;
}
import Z = O.I;
console.log(O.I.v, O.K.z, O.E.Q, O.J.v, Z.v, Object.keys(O));

// The fields of parameter properties come first, and get their values right after super().
class P { x = this.q; constructor(public q: number) { console.log(this.x, Object.keys(this)) } }
class C extends P {
    y = this.r;
    constructor(private r: number) { const t = r * 2; console.log("before"); super(t); console.log(this.r, this.q, Object.keys(this)) }
}
new C(4);
