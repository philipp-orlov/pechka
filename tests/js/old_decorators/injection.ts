import { S } from './types';
// what frameworks do: injection by the constructor's types, an entity's columns, a lazily called function with classes in it
const meta = new Map<any, Map<string, any>>();
(Reflect as any).metadata = (k: string, v: any) => (t: any, p?: any) => { const key = p === undefined ? t : t.constructor; const m = meta.get(key) ?? new Map(); m.set(p === undefined ? k : `${k}:${String(p)}`, v); meta.set(key, m) };
const Injectable = (): ClassDecorator => (t) => {}, Column = (o: { type?: () => any } = {}): PropertyDecorator => (t, p) => { (cols[t.constructor.name] ??= []).push([p, o.type?.()?.name]) };
const cols: any = {};
@Injectable() class Db { url = 'db' }
@Injectable() export class Repo { constructor(private readonly db: Db, readonly s: S) {} where() { return this.db.url + (this.s instanceof S) } }
const get = <T>(c: new (...a: any[]) => T): T => new c(...(meta.get(c)?.get('design:paramtypes') ?? []).map(get));
console.log(get(Repo).where());
abstract class Entity { @Column() id!: number }
export default class User extends Entity { @Column({ type: () => Db }) name: string = 'n'; @Column() declare age?: number; plain = 1; static create(this: void) { return new User() } }
console.log(User.create(), cols, meta.get(User));
function later() { const log: string[] = []; const L = (n: string) => (t: any, k: string, d: PropertyDescriptor) => { const f = d.value; d.value = function (...a: any[]) { log.push(n + a); return f.apply(this, a) } };
  class T { v = 2; @L('add') add(@((() => {}) as any) x: number) { return this.v + x } } return [new T().add(3), log] }
console.log(later(), later());
namespace NS { @Injectable() export class In { constructor(a: Db) {} } } console.log(meta.get(NS.In));
const freeze: ClassDecorator = (c) => Object.freeze(c); @freeze @Injectable() class Fz {} console.log(Object.isFrozen(Fz), Fz.toString().slice(0, 9));
