// bun:jsc: what the engine answers, and the export `__esModule` of bun:sqlite.
import * as jsc from 'bun:jsc';
import jscDefault from 'bun:jsc';
import * as sqlite from 'bun:sqlite';
import Database from 'bun:sqlite';

const T = (label, f) => { try { console.log(label, f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.message); } };

console.log(Object.keys(jsc).sort().join(' '));
console.log(Object.keys(jsc).filter((k) => k !== 'default').every((k) => typeof jsc[k] === 'function' && jsc[k].length === 1 && jscDefault[k] === jsc[k]));
console.log(sqlite.__esModule, Database === sqlite.Database, Object.keys(sqlite).sort());

const bytes = jsc.serialize({ a: [1, 'x', new Date(0)], m: new Map([[1, 2]]), s: new Set(['v']) });
const back = jsc.deserialize(bytes);
console.log(bytes.constructor.name, back.a[2] instanceof Date, back.a[2].getTime(), back.m.get(1), back.s.has('v'), back.a.slice(0, 2));
const asBuffer = jsc.serialize('text', { binaryType: 'nodebuffer' });
console.log(Buffer.isBuffer(asBuffer), jsc.deserialize(asBuffer), jsc.deserialize(new Uint8Array(asBuffer)));
T('serialize a function', () => { try { jsc.serialize(() => 1); } catch (e) { return [e.constructor.name, e.name]; } });
T('deserialize a string', () => jsc.deserialize('x'));

const stats = jsc.heapStats();
console.log(['heapSize', 'heapCapacity', 'extraMemorySize', 'objectCount', 'protectedObjectCount', 'globalObjectCount', 'protectedGlobalObjectCount']
    .map((k) => typeof stats[k]), typeof stats.objectTypeCounts, typeof stats.protectedObjectTypeCounts, stats.heapSize > 0);
const usage = jsc.memoryUsage();
console.log(Object.keys(usage), Object.values(usage).every((v) => typeof v === 'number'), usage.current > 0, usage.peak >= usage.current);
console.log(typeof jsc.heapSize(), jsc.heapSize() > 0, typeof jsc.gcAndSweep(), typeof jsc.fullGC(), typeof jsc.edenGC());

let ran = 0;
Promise.resolve().then(() => (ran = 1));
console.log(jsc.drainMicrotasks(), ran);

console.log(jsc.setTimeZone('America/New_York'), new Date(0).getHours(), jsc.setTimezone('Asia/Tokyo'), new Date(0).getHours());
console.log(jsc.setTimeZone('UTC'), new Date(0).getHours());
T('no such zone', () => jsc.setTimeZone('No/Such'));
T('no zone', () => jsc.setTimeZone());

console.log(jsc.describe(1), typeof jsc.describe({ a: 1 }), typeof jsc.describeArray([1, 2]), typeof jsc.jscDescribe('s'), typeof jsc.jscDescribeArray([]));
console.log(jsc.noInline(() => 1), jsc.noFTL(() => 1), jsc.noOSRExitFuzzing(() => 1), jsc.optimizeNextInvocation(() => 1), jsc.releaseWeakRefs());
console.log(jsc.numberOfDFGCompiles(() => 1), jsc.reoptimizationRetryCount(() => 1), jsc.totalCompileTime(() => 1), jsc.isRope('flat'), jsc.bytecodeOrderStats());
console.log(jsc.setRandomSeed(42), jsc.getRandomSeed(), Array.isArray(jsc.getProtectedObjects()), jsc.estimateShallowMemoryUsageOf(1));
console.log(jsc.callerSourceOrigin().split(/[\\/]/).pop(), jsc.startSamplingProfiler(), typeof jsc.samplingProfilerStackTraces());
T('codeCoverageForFile', () => jsc.codeCoverageForFile('x', 'y'));
console.log(Object.keys(jsc.generateHeapSnapshotForDebugging()));
const calls = [];
const profile = jsc.profile((a, b) => { calls.push(a + b); }, 1, 40, 2);
console.log(Object.keys(profile), typeof profile.functions, typeof profile.bytecodes, typeof profile.stackTraces, calls);
