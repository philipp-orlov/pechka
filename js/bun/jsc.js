// bun:jsc. The names are JavaScriptCore's; what the libscript engine can answer is real (the heap's numbers, a
// collection, structured clones, the time zone, the microtask queue), the rest answers with a neutral value.
'use strict';

function heapSize(_) { return native.memoryUsage().heapUsed; }
function collect(_) { native.gc(); return heapSize(); }

function heapStats(_) {
    const m = native.memoryUsage(true);
    return {
        heapSize: m.heapUsed, heapCapacity: m.heapTotal, extraMemorySize: m.mallocUsed, objectCount: m.liveObjects,
        protectedObjectCount: 0, globalObjectCount: 1, protectedGlobalObjectCount: 1,
        // (The engine does not count its objects by type.)
        objectTypeCounts: {}, protectedObjectTypeCounts: {},
    };
}
function memoryUsage(_) {
    const current = native.memoryUsage().rss;
    const u = process.resourceUsage();
    const peak = Math.max(current, u.maxRSS * 1024);
    return { current, peak, currentCommit: current, peakCommit: peak, pageFaults: (u.majorPageFault || 0) + (u.minorPageFault || 0) };
}

function serialize(value) {
    const options = arguments[1];
    const u8 = require('internal/serialize').serialize(value);
    if (options && options.binaryType === 'nodebuffer') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
    const shared = new SharedArrayBuffer(u8.byteLength);
    new Uint8Array(shared).set(u8);
    return shared;
}
function deserialize(bytes) {
    if (ArrayBuffer.isView(bytes)) bytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    else if (bytes instanceof ArrayBuffer || bytes instanceof SharedArrayBuffer) bytes = new Uint8Array(bytes);
    else throw new TypeError('First argument must be an ArrayBuffer');
    try { return require('internal/serialize').deserialize(bytes); } catch { throw new TypeError('Unable to deserialize data.'); }
}

function setTimeZone(zone) {
    if (typeof zone !== 'string') throw new TypeError('setTimeZone requires a timezone string');
    // (Windows has no zone files: its zones are ICU's.)
    const known = process.platform === 'win32' ? native.zone(zone) !== undefined : require('node/fs').existsSync('/usr/share/zoneinfo/' + zone);
    if (zone !== 'UTC' && !known) throw new TypeError(`Invalid timezone: "${zone}"`);
    process.env.TZ = zone;
    return zone === 'UTC' ? 'Etc/UTC' : zone;
}

// What a value is, in a line (JavaScriptCore prints its cell and structure here).
function describe(value) {
    if (Number.isInteger(value) && value === (value | 0)) return 'Int32: ' + value;
    if (typeof value === 'number') return 'Double: ' + value;
    if (typeof value === 'string') return 'String: ' + JSON.stringify(value);
    if (value === null || typeof value !== 'object' && typeof value !== 'function') return String(value);
    return (typeof value === 'function' ? 'Function' : value.constructor && value.constructor.name || 'Object') + ': ' + Object.keys(value).length + ' own properties';
}
function describeArray(value) {
    return Array.isArray(value) ? `<Array; public length: ${value.length}>` : '<Not a JSArray>';
}

let seed = (Math.random() * 4294967296) >>> 0;

function profile(callback) {
    const empty = { functions: '', bytecodes: '', stackTraces: { traces: [] } };
    // (callback, the sample interval, then the callback's arguments)
    const result = callback(...Array.prototype.slice.call(arguments, 2));
    return result && typeof result.then === 'function' ? result.then(() => empty) : empty;
}

module.exports = {
    serialize, deserialize, setTimeZone, setTimezone: (zone) => setTimeZone(zone),
    heapSize, heapStats, memoryUsage,
    gcAndSweep: collect, fullGC: (_) => collect(), edenGC: (_) => collect(),
    drainMicrotasks(_) { native.drainJobs(); },
    describe, jscDescribe: (value) => describe(value), describeArray, jscDescribeArray: (value) => describeArray(value),
    // The engine has one tier of compiled code and no profiler, and its strings are flat.
    isRope: (_) => false,
    noInline(_) {}, noFTL(_) {}, noOSRExitFuzzing(_) {}, optimizeNextInvocation(_) {}, releaseWeakRefs(_) {},
    numberOfDFGCompiles: (_) => 0, reoptimizationRetryCount: (_) => 0, totalCompileTime: (_) => 0,
    estimateShallowMemoryUsageOf: (_) => 0,
    percentAvailableMemoryInUse(_) { return null; },
    getProtectedObjects: (_) => [],
    bytecodeOrderStats: (_) => null,
    // (Math.random cannot be seeded in this engine: the seed is kept and read back.)
    getRandomSeed: (_) => seed,
    setRandomSeed(value) { seed = value >>> 0; },
    callerSourceOrigin(_) {
        const line = (new Error().stack || '').split('\n')[2] || '';
        const m = /\(?((?:\/|[A-Za-z]:\\)[^():]*)(?::\d+){0,2}\)?$/.exec(line.trim());
        return m ? m[1] : '';
    },
    codeCoverageForFile(_) { throw new Error('No source for file'); },
    startSamplingProfiler(_) {}, samplingProfilerStackTraces: (_) => ({ traces: [] }),
    generateHeapSnapshotForDebugging: (_) => ({ version: 2, type: 'Inspector', nodes: [], nodeClassNames: [], edges: [], edgeTypes: [], edgeNames: [], roots: [], labels: [] }),
    profile,
    startRemoteDebugger(_) { throw require('internal/errors').notImplemented('jsc.startRemoteDebugger'); },
};
