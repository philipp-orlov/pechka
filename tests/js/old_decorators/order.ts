(Reflect as any).metadata ??= (k: string, v: any) => (t: any, p?: any) => { console.log('meta', k, p, Array.isArray(v) ? v.map((x: any) => x?.name) : v?.name ?? v) };
const d = (n: string) => { console.log('eval', n); return (...a: any[]) => { console.log('call', n, typeof a[0], a[1], typeof a[2] === 'object' ? Object.keys(a[2]) : a[2]) } };
interface I { a: 1 }
class Svc {}
@d('class')
class A {
    @d('field') f: string = 'x';
    @d('static') static s: number;
    @d('opt') o?: Svc;
    constructor(@d('p0') private svc: Svc, @d('p1') readonly n: number, i: I) {}
    @d('method') m(@d('mp') a: string, b: Svc[]): Promise<void> { return null! }
    @d('getter') get g(): boolean { return true }
}
console.log(new A(new Svc(), 1, null!), A.name);
const Rep = (t: any) => class Z extends t { extra = 1 } as any;
@Rep class R { static make() { return new R() } }
console.log(R.make());
