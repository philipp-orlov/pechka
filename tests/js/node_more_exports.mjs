
import util from 'node:util'; import Module from 'node:module'; import v8 from 'node:v8'; import vm from 'node:vm'; import url from 'node:url';
import events from 'node:events'; import buffer from 'node:buffer'; import path from 'node:path'; import assert from 'node:assert'; import dnsp from 'node:dns/promises'; import timers from 'node:timers';
const T = async (label, f) => { try { const v = await f(); console.log(label, '=>', typeof v === 'object' && v !== null ? JSON.stringify(v)?.slice(0, 500) : v); } catch (e) { console.log(label, 'THROWS', e?.constructor?.name, e?.code, e?.message); } };
process.noDeprecation = true;
// util
await T('MIMEType', () => { const m = new util.MIMEType('text/html; charset=UTF-8; q="a b"'); return [m.type, m.subtype, m.essence, String(m), m.params.get('charset'), [...m.params.keys()], m.params.has('q'), String(m.params), JSON.stringify(m), m.params.constructor.name]; });
await T('MIME more', () => { const m = new util.MIMEType('TEXT/Plain ; A=1;b="x\\"y" ;a=2; c'); return [String(m), [...m.params], m.params.get('nope'), String(new util.MIMEType('a/b;x=')), String(new util.MIMEType('a/b;x="";y=z w'))]; });
await T('MIME bad sub', () => new util.MIMEType('a/'));
await T('MIME bad sub2', () => new util.MIMEType('a/b c'));
await T('MIME set bad', () => { const m = new util.MIMEType('a/b'); m.params.set('a b', 'c'); });
await T('getCallSites', () => { function here() { return util.getCallSites(); } const s = here(); return [Array.isArray(s), s.length > 0, Object.keys(s[0]), typeof s[0].scriptName, typeof s[0].lineNumber, util.getCallSites(1).length]; });
await T('module misc', () => [Module._pathCache, typeof Module._findPath, Module._initPaths(), Module._preloadModules(), Array.isArray(Module.globalPaths), Module.constants, Module.flushCompileCache(), typeof Module.runMain, Module._stat('/'), Module._stat('/etc/hostname'), Module._stat('/no/such')]);
await T('SourceMap', () => { const sm = new Module.SourceMap({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA;AACA' }); return [sm.payload, sm.findEntry(0, 0), sm.findEntry(1, 0), sm.findOrigin(1, 1), sm.lineLengths]; });
await T('_extensions', () => [Object.keys(Module._extensions).sort(), typeof Module._extensions['.js'], Module._extensions['.json'].length]);
await T('vm.SyntheticModule', async () => { const m = new vm.SyntheticModule(['a'], function () { this.setExport('a', 5); }); const s0 = m.status; await m.link(() => {}); const s1 = m.status; await m.evaluate(); return [s0, s1, m.status, m.namespace.a, typeof m.identifier, m instanceof vm.Module]; });
await T('vm.Script props', () => { const s = new vm.Script('1', { filename: 'f.js' }); return [s.sourceMapURL, s.cachedDataRejected, typeof s.createCachedData()]; });
await T('v8 misc', () => [v8.getCppHeapStatistics(), Object.keys(v8.promiseHooks), typeof v8.Serializer, typeof v8.Deserializer, typeof v8.DefaultSerializer, typeof v8.DefaultDeserializer]);
await T('v8 GCProfiler', () => { const p = new v8.GCProfiler(); const a = p.start(); const r = p.stop(); return [a, typeof r.startTime, r.version, r.statistics, p.stop()]; });
await T('dnsp', () => [typeof dnsp.resolveNaptr, typeof dnsp.Resolver.prototype.resolveNaptr, typeof new dnsp.Resolver().resolve4, new dnsp.Resolver().getServers().length > 0]);
await T('AssertionError toString', () => { const e = new assert.AssertionError({ message: 'boom' }); return [Object.prototype.hasOwnProperty.call(assert.AssertionError.prototype, 'toString'), e.toString()]; });
await T('MIMEType set', () => { const m = new util.MIMEType('Text/Plain'); m.type = 'application'; m.subtype = 'json'; m.params.set('a', 'b c'); m.params.set('z', '1'); m.params.delete('z'); return [String(m), [...m.params]]; });
await T('MIMEType bad', () => new util.MIMEType('nope'));
await T('MIMEType bad2', () => new util.MIMEType('a/b; =x'));
await T('MIMEType bad type', () => { const m = new util.MIMEType('a/b'); m.type = 'a b'; });
await T('_errnoException', () => { const e = util._errnoException(-2, 'open', 'orig'); return [e.name, e.message, e.code, e.errno, e.syscall]; });
await T('_errnoException2', () => { const e = util._errnoException(-13, 'read'); return [e.message, e.code]; });
await T('convertProcessSignalToExitCode', () => [util.convertProcessSignalToExitCode('SIGTERM'), util.convertProcessSignalToExitCode('SIGKILL'), util.convertProcessSignalToExitCode('SIGINT')]);
await T('convertProcessSignalToExitCode bad', () => util.convertProcessSignalToExitCode('SIGNOPE'));
await T('getSystemErrorMessage', () => [util.getSystemErrorMessage(-2), util.getSystemErrorMessage(-13), util.getSystemErrorMessage(-98)]);
await T('getSystemErrorName', () => [util.getSystemErrorName(-2), util.getSystemErrorMap().get(-2)]);
await T('parseEnv', () => util.parseEnv('A=1\nB="two words"\n# c\nexport C=\'x\' # y\nD=a b\nE=`back`\nF="l1\\nl2"\nG=\n H = spaced '));
await T('parseEnv bad', () => util.parseEnv(5));
await T('setTraceSigInt', () => util.setTraceSigInt(true));
await T('log type', () => typeof util.log);
await T('isEventTarget', () => [util.types.isEventTarget(new EventTarget()), util.types.isEventTarget({}), util.types.isEventTarget(new events())]);
// module
await T('_resolveLookupPaths', () => [Module._resolveLookupPaths('./x', { paths: ['/a/node_modules'], filename: '/a/b.js' }), Module._resolveLookupPaths('pkg', { paths: ['/a/node_modules'] }), Module._resolveLookupPaths('fs')]);
await T('_findPath', () => [Module._findPath('/no/such/x', []), typeof Module._findPath('fs', [])]);
await T('findSourceMap', () => Module.findSourceMap('/no/such.js'));
await T('register', () => Module.register('./x.mjs'));
// v8
// vm
await T('vm.createScript', () => { const s = vm.createScript('1+2'); return [s instanceof vm.Script, s.runInThisContext()]; });
await T('vm.Module', () => [typeof vm.Module, typeof vm.SourceTextModule, typeof vm.SyntheticModule]);
// url
await T('fileURLToPathBuffer', () => [String(url.fileURLToPathBuffer('file:///a/b%20c')), Buffer.isBuffer(url.fileURLToPathBuffer(new URL('file:///x')))]);
await T('fileURLToPathBuffer bad', () => url.fileURLToPathBuffer('http://x/'));
await T('USP', () => { const u = new URLSearchParams('a=1&b=2'); return [u.toJSON?.(), u.length, u.size]; });
await T('Url', () => { const u = new url.Url(); u.parse('http://a.com:80/p?q=1#h'); return [u.host, u.pathname, u.query, typeof u.resolveObject, typeof u.parseHost]; });
// events
await T('events.getMaxListeners', () => { const e = new events(); e.setMaxListeners(3); const t = new EventTarget(); return [events.getMaxListeners(e), events.getMaxListeners(t), events.prototype === events.EventEmitter.prototype, typeof events.kMaxEventTargetListeners, typeof events.kMaxEventTargetListenersWarned]; });
await T('events.setMaxListeners target', () => { const t = new EventTarget(); events.setMaxListeners(5, t); return events.getMaxListeners(t); });
await T('EEAR', () => { const e = new events.EventEmitterAsyncResource({ name: 'X' }); return [typeof e.asyncResource, e.asyncId === e.asyncResource.asyncId(), typeof e.emitDestroy, typeof e.triggerAsyncId]; });
// buffer
await T('resolveObjectURL', async () => { const b = new Blob(['hi']); const u = URL.createObjectURL(b); const r = buffer.resolveObjectURL(u); const out = [r instanceof Blob, await r.text(), buffer.resolveObjectURL('blob:nope'), buffer.resolveObjectURL('x')]; URL.revokeObjectURL(u); out.push(buffer.resolveObjectURL(u)); return out; });
await T('Buffer slices', () => { const b = Buffer.from('héllo wörld'); return [b.asciiSlice(0, 3), b.latin1Slice(0, 3), b.utf8Slice(0, 6), b.hexSlice(0, 3), b.base64Slice(0, 3), b.base64urlSlice(0, 4), b.ucs2Slice(0, 4).length, b.utf16leSlice(0, 4).length, b.utf8Slice(), b.hexSlice(8)]; });
await T('Buffer writes', () => { const b = Buffer.alloc(16); return [b.asciiWrite('abc', 0), b.latin1Write('é', 3), b.utf8Write('é', 4), b.hexWrite('ff00', 6), b.base64Write('aGk=', 8), b.base64urlWrite('aGk', 10), b.ucs2Write('z', 12), b.utf16leWrite('y', 14), b.toString('hex')]; });
await T('Buffer aliases', () => { const b = Buffer.alloc(8); b.writeDouble?.(1.5); return [typeof b.readBigInt64, typeof b.readDouble, typeof b.readFloat, typeof b.readInt16, typeof b.readInt32, typeof b.writeUInt16, typeof b.writeUint32, b.readDouble?.(0), b.readBigUInt64 === b.readBigUInt64LE, b.readInt16 === b.readInt16LE, b.writeFloat === b.writeFloatLE]; });
await T('Buffer write bad', () => Buffer.alloc(2).utf8Write('abc', 5));
// path
await T('path._makeLong', () => [path._makeLong('/a/b'), path._makeLong === path.toNamespacedPath, path.win32._makeLong('C:\\a'), path.posix._makeLong('x')]);
// assert
await T('assert.Assert', () => { const a = new assert.Assert({ diff: 'simple' }); let m; try { a.equal(1, 2); } catch (e) { m = [e.name, e.code]; } return [typeof assert.Assert, Object.keys(a).length > 10, m, typeof a.ok, a.strictEqual(1, 1), assert.strict.Assert === assert.Assert, typeof a.Assert, typeof a.AssertionError, typeof a.CallTracker, typeof a.strict]; });
await T('assert.Assert strict', () => { const a = new assert.Assert({ strict: true }); try { a.equal(1, '1'); return 'loose'; } catch (e) { return 'strict'; } });
await T('assert.Assert call', () => assert.Assert());
await T('CallTracker', () => { const t = new assert.CallTracker(); const f = t.calls((x) => x, 2); f(1); const rep = t.report(); const calls = t.getCalls(f); t.reset(f); let v; try { t.verify(); } catch (e) { v = [e.code, e.message]; } return [rep.length, Object.keys(rep[0]), rep[0].message, calls, t.getCalls(f), v]; });
// dns/promises
// timers
await T('enroll', () => [typeof timers.enroll, timers.enroll.length, typeof timers.unenroll, typeof timers.active, typeof timers._unrefActive]);
