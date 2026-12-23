// What stays code when the types go. (The mapped type makes the engine's own parser refuse the file.)
type M<T> = { -readonly [K in keyof T]-?: T[K] };
const log = (...a: any[]) => console.log(...a);
const f = (x: any): any => (log('called', x), f);
let a = f as any
(log)('not a call of f')
let b = f!
;[1, 2].forEach((x) => log(x))
let c = f satisfies unknown
`template`
const g = f<number>
log(typeof g)
const obj = () => <M<{ a: 1 }>>{ a: 1 };
log(obj());
function r(v: unknown) {
    return <any>
        v;
}
log(r(5));
const arrow = (x: number)
    : {
        a: number
    } => ({ a: x });
log(arrow(2));
const gen = async <
    T,
>(x: T) => x;
log(await gen(3));
class A<T> implements Iterable<T> {
    get: number
    foo() { return this.get; }
    public static readonly ['x']: number = 1
    private ['y'] = 2
    protected override = 3
    declare z: string
    ['w']!: number
    *[Symbol.iterator](): Iterator<T> { yield 'it' as any }
    m?(): void
    q?: string;
    bar(this: A<T>, ...rest: `a${string}`[]): asserts this is A<any> { log('bar', rest.length) }
    constructor(public readonly p: number, private o?: string) { this.get = p }
    static of<T>(this: new (n: number) => A<T>, n: number) { return new this(n) }
}
const i = new A<string>(7, 'o');
i.bar('ab', 'ac');
log(i.foo(), A.x, [...i], Object.keys(i), A.of(3).p);
abstract class B extends A<string> { abstract h(): void; abstract k: number; constructor() { super(1) } }
class C extends B { h() { log('h', super.foo()) } k = 4 }
new C().h();
function over(a: string): string; function over(a: number): number;
function over(a: any) { return a }
log(over(1), over('s'));
enum E { A = 1 << 2, B = A | 1, C = `c`.length as number }
const enum F { X = 'x' }
namespace N { export const v = E.B as number; export type T = 1; export namespace I { export interface J {} } }
declare namespace D { const v: number; }
declare global { interface Window { a: 1 } }
log(E.B, E[4], E.C, F.X, N.v, Object.keys(N));
label: for (const [k, v] of Object.entries({ a: 1 }) as [string, number][]) { log(k, v); continue label }
try { throw new Error('e') } catch (e: unknown) { log((e as Error).message) }
const o = { m<T>(x: T): x is T { return !!x }, get z(): number { return 1 }, async *n(): AsyncGenerator<1> { yield 1 }, ['a' as string]: 1 as const };
log(o.m(1), o.z, o.a, (await o.n().next()).value);
log(1 < 2, 3 > 2, f?.<number>(9) === f, new Map<string, Array<Array<number>>>().size, (<any>o).z);
let t = (x: any): x is string => typeof x === 'string', u = t('a') ? (1 as number) : (2);
log(u, ((x?: number, y = 1 as number) => (x ?? 0) + y)());
if (u) var w = 1 as any
else w = 2
log(w)
export type { M }; export default i as unknown as Iterable<string>
