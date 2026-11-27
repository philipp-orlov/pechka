// node:v8, the parts programs read without V8 itself: heap numbers (from the engine's), the startup snapshot hooks
// (never building one), serialize and deserialize (structured clone as JSON-free bytes: not yet).
'use strict';

function heapStatistics() {
    const m = process.memoryUsage();
    return {
        total_heap_size: m.heapTotal, total_heap_size_executable: 0, total_physical_size: m.heapTotal,
        total_available_size: 4294967296 - m.heapUsed, used_heap_size: m.heapUsed, heap_size_limit: 4294967296,
        malloced_memory: m.external, peak_malloced_memory: m.external, does_zap_garbage: 0, number_of_native_contexts: 1,
        number_of_detached_contexts: 0, total_global_handles_size: 0, used_global_handles_size: 0, external_memory: m.external,
    };
}
function unavailable(what) { return () => { throw require('internal/errors').notImplemented(`v8.${what}`); }; }

module.exports = {
    getHeapStatistics: heapStatistics,
    getHeapSpaceStatistics: () => [],
    getHeapCodeStatistics: () => ({ code_and_metadata_size: 0, bytecode_and_metadata_size: 0, external_script_source_size: 0, cpu_profiler_metadata_size: 0 }),
    cachedDataVersionTag: () => 0,
    setFlagsFromString() {},
    isStringOneByteRepresentation: (s) => !/[^\x00-\xff]/.test(s),
    startupSnapshot: { isBuildingSnapshot: () => false, addSerializeCallback() {}, addDeserializeCallback() {}, setDeserializeMainFunction() {} },
    serialize: unavailable('serialize'),
    deserialize: unavailable('deserialize'),
    getHeapSnapshot: unavailable('getHeapSnapshot'),
    writeHeapSnapshot: unavailable('writeHeapSnapshot'),
    takeCoverage() {},
    stopCoverage() {},
};
