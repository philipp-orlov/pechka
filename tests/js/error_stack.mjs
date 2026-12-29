// `stack` of an error, whose first line is made when it is first read: what a program sees is as in Bun, which gave the output.
import { inspect } from 'node:util';
const head = s => typeof s === 'string' ? s.split('\n    at ')[0].split('\n').slice(0, 2).join('|') : typeof s;
const t = (n, f) => { let r; try { r = f(); } catch (e) { r = 'throws ' + e.name + ': ' + e.message.slice(0, 60); } console.log(n + ' = ' + (typeof r === 'string' ? r : JSON.stringify(r))); };
const desc = (o, k = 'stack') => { const d = Object.getOwnPropertyDescriptor(o, k); return d ? [Object.keys(d).join(), 'value' in d ? head(d.value) : typeof d.get, d.writable, d.enumerable, d.configurable].join(' ') : 'none'; };
class H extends Error { constructor(m) { super(m); this.name = 'HttpError'; } }
class F extends Error { name = 'Field'; }
class P extends Error { } P.prototype.name = 'Proto';
class C extends Error { constructor(m) { super(m); Error.captureStackTrace(this, C); this.name = 'Cap'; } }
class S extends Error { stack = 'mine'; }
class G extends Error { get stack() { return 'getter'; } }
class T extends Error { toString() { console.log('called'); return 'T!'; } }
const late = (n, m) => { const e = new Error(m ?? 'm'); e.name = n; return e; };
t('ctor name', () => head(new H('m').stack));
t('field', () => head(new F('m').stack));
t('proto', () => head(new P('m').stack));
t('capture', () => head(new C('m').stack));
t('own field', () => new S('m').stack);
t('own field desc', () => desc(new S('m')));
t('getter', () => head(new G('m').stack));
t('toString', () => head(new T('m').stack));
t('late name', () => head(late('X').stack));
t('late message', () => { const e = new Error('a'); e.message = 'b'; return head(e.stack); });
t('stays', () => { const e = new Error('a'); e.stack; e.message = 'b'; e.name = 'Z'; return head(e.stack); });
t('no message keys', () => Reflect.ownKeys(new Error()).includes('stack'));
t('for in', () => { const k = []; for (const x in late('X')) k.push(x); return k; });
t('desc', () => desc(late('X')));
t('Reflect.desc', () => { const d = Reflect.getOwnPropertyDescriptor(late('X'), 'stack'); return [Object.keys(d), head(d.value)]; });
t('descs', () => { const d = Object.getOwnPropertyDescriptors(late('X')).stack; return [Object.keys(d), head(d.value)]; });
t('desc many', () => { let r; for (let i = 0; i < 3000; i++) r = desc(late('X')); return r; });
t('has', () => [Object.hasOwn(late('X'), 'stack'), 'stack' in new Error, late('X').hasOwnProperty('stack'), late('X').propertyIsEnumerable('stack')]);
t('delete', () => { const e = late('X'); return [delete e.stack, typeof e.stack, 'stack' in e, Object.hasOwn(e, 'stack')]; });
t('delete after', () => { const e = late('X'); e.stack; return [delete e.stack, typeof e.stack]; });
t('write', () => { const e = late('X'); e.stack = 5; return [e.stack, desc(e)]; });
t('write read', () => { const e = late('X'); e.stack; e.stack = 5; return [e.stack, desc(e)]; });
t('append', () => { const e = late('X'); e.stack += '\nmore'; return [head(e.stack), e.stack.endsWith('\nmore')]; });
t('define value', () => { const e = late('X'); Object.defineProperty(e, 'stack', { value: 1 }); return desc(e); });
t('define ro', () => { const e = late('X'); Object.defineProperty(e, 'stack', { writable: false }); try { e.stack = 1; } catch (x) { return [x.name, desc(e)]; } });
t('define get', () => { const e = late('X'); Object.defineProperty(e, 'stack', { get() { return 7; } }); return [e.stack, desc(e)]; });
t('Reflect.define', () => { const e = late('X'); return [Reflect.defineProperty(e, 'stack', { enumerable: false }), desc(e)]; });
t('frozen', () => { const e = Object.freeze(late('X')); let w; try { e.stack = 1; } catch (x) { w = x.name; } return [head(e.stack), desc(e), Object.isFrozen(e), w]; });
t('frozen then read twice', () => { const e = Object.freeze(late('X')); return e.stack === e.stack; });
t('sealed', () => { const e = Object.seal(late('X')); return [head(e.stack), desc(e), Object.isSealed(e), Object.isFrozen(e)]; });
t('not extensible', () => { const e = Object.preventExtensions(late('X')); return [head(e.stack), desc(e), Object.isExtensible(e), Object.isFrozen(e)]; });
t('isFrozen', () => Object.isFrozen(late('X')));
t('inherits', () => { const e = late('X'), o = Object.create(e); o.name = 'O'; const a = head(o.stack); return [a, head(e.stack), Object.hasOwn(o, 'stack')]; });
t('inherits write', () => { const e = late('X'), o = Object.create(e); o.stack = 3; return [desc(o), head(e.stack)]; });
t('proxy', () => { const e = late('X'); const p = new Proxy(e, {}); return [head(p.stack), desc(e)]; });
t('proxy desc', () => desc(new Proxy(late('X'), {})));
t('proxy set', () => { const e = late('X'), p = new Proxy(e, {}); p.stack = 9; return desc(e); });
t('Reflect.get', () => head(Reflect.get(late('X'), 'stack', {})));
t('Reflect.set', () => { const e = late('X'), o = {}; return [Reflect.set(e, 'stack', 4, o), o.stack, head(e.stack)]; });
t('setPrototypeOf', () => { const e = new Error('m'); Object.setPrototypeOf(e, P.prototype); return head(e.stack); });
t('setPrototypeOf null', () => { const e = new Error('m'); Object.setPrototypeOf(e, null); return head(e.stack); });
t('clone', () => { const e = late('X'), c = structuredClone(e); return [head(c.stack), c.name, c.message, desc(c)]; });
t('clone TypeError', () => { const e = new TypeError('m'); e.message = 'n'; const c = structuredClone(e); return [head(c.stack), c.message, head(e.stack)]; });
t('clone frozen', () => head(structuredClone(Object.freeze(late('X'))).stack));
t('clone after', () => { const e = late('X'); e.stack; e.message = 'z'; const c = structuredClone(e); return [head(c.stack), c.message]; });
t('assign', () => Object.keys(Object.assign({}, late('X'))));
t('spread', () => Object.keys({ ...late('X') }));
t('json', () => JSON.stringify(late('X')));
t('capture error', () => { const e = new Error('a'); Error.captureStackTrace(e); e.name = 'Late'; return [head(e.stack), desc(e)]; });
t('capture after read', () => { const e = new Error('a'); e.stack; e.name = 'Late'; Error.captureStackTrace(e); return [head(e.stack), desc(e)]; });
t('capture frozen', () => { const e = Object.freeze(new Error('a')); Error.captureStackTrace(e); return 'ok'; });
t('capture deleted', () => { const e = new Error('a'); delete e.stack; Error.captureStackTrace(e); return head(e.stack); });
t('limit 1', () => { const l = Error.stackTraceLimit; Error.stackTraceLimit = 1; const e = late('X'); Error.stackTraceLimit = l; return e.stack.split('\n').length; });
t('limit later', () => { const l = Error.stackTraceLimit; const e = late('X'); Error.stackTraceLimit = 0; const n = e.stack.split('\n').length > 1; Error.stackTraceLimit = l; return n; });
t('inspect', () => inspect(late('X')).split('\n')[0]);
t('inspect class', () => inspect(new H('m')).split('\n')[0]);
t('engine error', () => { try { null.x; } catch (e) { e.name = 'E'; e.message = 'w'; return head(e.stack); } });
t('empty', () => { const e = new Error(); e.name = ''; return head(e.stack); });
t('newline', () => { const e = late('\nA', 'b'); return [head(e.stack), e.stack === e.stack]; });
t('name number', () => head(late(5).stack));
t('name undefined', () => head(late(undefined).stack));
t('name null', () => head(late(null).stack));
t('call', () => { const e = Error('m'); e.name = 'Y'; return head(e.stack); });
t('old style', () => { function M(m) { const e = Error.call(this, m); this.message = m; this.stack = e.stack; } M.prototype = Object.create(Error.prototype); M.prototype.name = 'M'; return head(new M('q').stack); });
t('hot read', () => { let bad = 0; for (let i = 0; i < 20000; i++) { const e = i & 1 ? new H('m' + i) : late('X', 'n' + i); if (head(e.stack) !== (i & 1 ? 'HttpError: m' : 'X: n') + i) bad++; if (typeof e.stack !== 'string') bad++; } return bad; });
t('hot write', () => { let bad = 0; for (let i = 0; i < 20000; i++) { const e = new H('m'); e.stack = i; if (e.stack !== i || Object.keys(e).includes('stack')) bad++; } return bad; });
t('hot mixed', () => { const all = []; for (let i = 0; i < 200; i++) { const e = new H('m' + i); if (i % 3) e.stack; if (i % 5 === 0) e.stack = 'w'; all.push(e, Object.create(e), { stack: 's' }); } const rd = e => e.stack; let n = 0; for (let k = 0; k < 100; k++) for (const e of all) { const s = rd(e); n += head(s).length; } return n; });
// (a clone has a stack only when it is a string)
for (const s of [5, undefined, null, {}, 'x', '', 'x\n    at y']) { const e = new Error('m'); e.stack = s; const c = structuredClone(e); console.log(String(s), Object.hasOwn(c, 'stack'), typeof c.stack, c.stack === s, JSON.stringify(c.stack)?.length > 30); }
{ const e = new Error('m'); delete e.stack; const c = structuredClone(e); console.log(Object.hasOwn(c, 'stack'), typeof c.stack); }
{ const e = new Error('m'); let n = 0; Object.defineProperty(e, 'stack', { get() { n++; return 'got'; } }); const c = structuredClone(e); console.log(typeof c.stack, n); }
