// Standard decorators and accessor fields in TypeScript.
const log: string[] = [];
function dec(name: string) { log.push('eval ' + name); return (value: any, ctx: any) => { log.push(`${name} ${ctx.kind} ${String(ctx.name)} ${ctx.static}`); }; }
function twice(f: Function, ctx: ClassMethodDecoratorContext) { return function (this: any, ...a: number[]) { return 2 * f.apply(this, a); }; }
function plus(_: undefined, ctx: ClassFieldDecoratorContext) { return (v: number) => v + 1; }
@dec('A')
class A<T = number> {
  @dec('f') f: number = 1;
  @plus public g = 5;
  @dec('m') m(x: number): number { return x; }
  @twice t(x: number, y?: number): number { return x + this.g; }
  @dec('s') static s(): void {}
  @dec('get') get v(): number { return this.f; }
  @dec('p') #p = 3;
  @dec('ro') private readonly q: string = 'q';
  constructor(public z: number, private w?: T) {}
  sum(): number { return this.#p + this.z; }
}
const a = new A(4);
console.log(a.f, a.g, a.t(1), a.v, a.sum(), a.z);
console.log(log.join('\n'));
