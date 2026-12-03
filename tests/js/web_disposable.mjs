// DisposableStack, AsyncDisposableStack, SuppressedError.
const d = (o) => Object.getOwnPropertyNames(o).sort().map(k => { const x = Object.getOwnPropertyDescriptor(o,k); return k+':'+(x.get?'get':typeof x.value==='function'?'fn'+x.value.length+'/'+x.value.name:typeof x.value)+(x.enumerable?'E':'')+(x.writable?'W':'')+(x.configurable?'C':''); }).join(' ');
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name+': '+e.message; } };
for (const n of ['DisposableStack','AsyncDisposableStack','SuppressedError']) {
  const C = globalThis[n];
  console.log(n, typeof C, C.length, C.name, Object.getOwnPropertyDescriptor(globalThis, n).enumerable);
  console.log(' proto', d(C.prototype), Object.getOwnPropertySymbols(C.prototype).map(s=>s.toString()+':'+(typeof C.prototype[s]==='function'?C.prototype[s].name:C.prototype[s])).join(' '));
}
console.log(Symbol.dispose.toString(), Symbol.asyncDispose.toString());
console.log(DisposableStack.prototype[Symbol.dispose] === DisposableStack.prototype.dispose, AsyncDisposableStack.prototype[Symbol.asyncDispose] === AsyncDisposableStack.prototype.disposeAsync);

const s = new DisposableStack();
console.log(String(s), s.disposed);
console.log(tr(()=>s.use(1)), '|', tr(()=>s.use({})), '|', tr(()=>s.use({[Symbol.dispose]: 1})), '|', tr(()=>s.adopt(1,2)), '|', tr(()=>s.defer(1)), '|', s.use(null), s.use(undefined));
const log = [];
const r = { [Symbol.dispose]() { log.push('r') } };
console.log(s.use(r) === r, s.adopt('v', (v) => log.push('adopt ' + v)), s.defer(() => log.push('defer')));
const fn = () => {}; fn[Symbol.dispose] = () => log.push('fn'); s.use(fn);
const m = s.move();
console.log(s.disposed, m.disposed, m instanceof DisposableStack, s.dispose(), log.length);
m.dispose(); console.log(log.join(','), m.disposed, m.dispose());
console.log(tr(()=>m.use(r)), '|', tr(()=>m.move()), '|', tr(()=>m.defer(fn)), '|', tr(()=>m.adopt(1, fn)));
console.log(tr(()=>DisposableStack.prototype.dispose.call({})), '|', tr(()=>Object.getOwnPropertyDescriptor(DisposableStack.prototype,'disposed').get.call({})), '|', tr(()=>DisposableStack.prototype.use.call(new AsyncDisposableStack(), r)));

const t = new DisposableStack();
t.defer(()=>{throw new Error('a')}); t.defer(()=>{ log.push('mid') }); t.defer(()=>{throw new Error('b')}); t.defer(()=>{throw new Error('c')});
try { t.dispose(); } catch (e) {
  console.log(e instanceof SuppressedError, e instanceof Error, JSON.stringify(e.message), e.error.message, e.suppressed instanceof SuppressedError, e.suppressed.error.message, e.suppressed.suppressed.message, Object.prototype.hasOwnProperty.call(e, 'message'));
}
const one = new DisposableStack(); one.defer(()=>{throw 7});
console.log(tr(()=>{ try { one.dispose(); } catch (e) { return e; } }));

const e = new SuppressedError(1,2,'m');
console.log(e.error, e.suppressed, e.message, e.name, String(e), SuppressedError(1,2) instanceof SuppressedError, Object.getPrototypeOf(SuppressedError)===Error, new SuppressedError(1,2).hasOwnProperty('message'), SuppressedError.prototype.message==='');
console.log(new SuppressedError(1, 2, 'msg', {cause: 1}).cause, Object.getOwnPropertyDescriptor(e, 'error'), new SuppressedError(1, 2, 5).message === '5', typeof e.stack);

const a = new AsyncDisposableStack();
console.log(String(a), a.disposed);
console.log(tr(()=>a.use(1)), '|', tr(()=>a.use({})), '|', tr(()=>a.adopt(1,2)), '|', tr(()=>a.defer(1)), '|', tr(()=>a.use({[Symbol.asyncDispose]: 1})));
a.use({[Symbol.dispose](){console.log('sync d'); return Promise.reject(new Error('not awaited')).catch(()=>{}) }});
a.use({[Symbol.asyncDispose](){console.log('async d')}, [Symbol.dispose](){console.log('wrong')}});
a.use(null);
a.adopt(5, async (v)=>{console.log('adopt', v)});
a.defer(async()=>{console.log('def')});
const p = a.disposeAsync();
console.log(p instanceof Promise, a.disposed);
console.log(await p, await a.disposeAsync());
console.log(tr(()=>a.use(r)), '|', tr(()=>a.move()), '|', tr(()=>Object.getOwnPropertyDescriptor(AsyncDisposableStack.prototype,'disposed').get.call({})));
console.log(await AsyncDisposableStack.prototype.disposeAsync.call({}).catch(e=>e.constructor.name+': '+e.message));
const a2 = new AsyncDisposableStack(); a2.defer(()=>{throw 1}); a2.defer(async ()=>{throw 2});
const a3 = a2.move();
console.log(a2.disposed, a3 instanceof AsyncDisposableStack, await a3.disposeAsync().catch(e=>[e.constructor.name,e.error,e.suppressed, e.message]));
console.log(typeof Iterator.prototype[Symbol.dispose], typeof Object.getPrototypeOf(Object.getPrototypeOf((async function*(){})()))[Symbol.asyncDispose]);
