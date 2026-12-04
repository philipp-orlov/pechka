// BuildMessage and ResolveMessage: the globals, and the errors of specifiers that name nothing.
const dir = import.meta.dir;
const clean = (s) => String(s).replaceAll(JSON.stringify(dir).slice(1, -1), '<dir>').replaceAll(dir, '<dir>').replaceAll('<dir>\\\\', '<dir>/').replaceAll('<dir>\\', '<dir>/');
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name + ': ' + e.message + ' | ' + e.code; } };
console.log(BuildError === BuildMessage, ResolveError === ResolveMessage);
for (const C of [BuildMessage, ResolveMessage]) {
  console.log(C.name, C.length, typeof C, Object.getPrototypeOf(C.prototype) === Error.prototype, C.prototype.name, Object.prototype.toString.call(C.prototype));
  console.log(Object.keys(C.prototype).sort().join(' '));
  console.log(tr(() => new C()), tr(() => new C('message')));
}
const show = async (f) => {
  try { await f(); console.log('no error'); } catch (e) {
    console.log(e instanceof ResolveMessage, e instanceof BuildMessage, e instanceof Error, e.constructor.name, Object.prototype.toString.call(e), Object.keys(e));
    console.log([e.name, clean(e.message), e.code, e.specifier, e.importKind, e.level, clean(e.referrer), e.position, e.line, e.column, e.requireStack?.map(clean)]);
    console.log(clean(e), '|', clean(JSON.stringify(e)), '|', clean(e[Symbol.toPrimitive]('string')), e[Symbol.toPrimitive]('number'));
    if (e.specifier !== 'no-such-package-xyz') console.log(clean(Bun.inspect(e)), clean(Bun.inspect([e])));
  }
};
await show(() => import('./does-not-exist.js'));
await show(() => require('./does-not-exist.cjs'));
await show(() => require('no-such-package-xyz'));
await show(() => import('no-such-package-xyz/sub/path.js'));
await show(() => import.meta.resolve('./nope.js'));
await show(() => Bun.resolveSync('./nope', dir));
await show(() => import('node:nope'));
await show(() => require.resolve('./nope-resolve'));
let e; try { await import('./does-not-exist.js'); } catch (x) { e = x; }
e.message = 'changed'; console.log(e.message, clean(e));
