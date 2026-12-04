// node:v8, the parts programs read without V8 itself: heap numbers (from the engine's), the startup snapshot hooks
// (never building one), serialize and deserialize (structured clones, in pechka's own format).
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
    // Structured clones as bytes, in pechka's own format (Bun writes JavaScriptCore's; neither reads V8's).
    serialize: (value) => { const u8 = require('internal/serialize').serialize(value); return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength); },
    deserialize: (bytes) => require('internal/serialize').deserialize(bytes),
    getHeapSnapshot() { return require('bun/heap_snapshot').getHeapSnapshot(); },
    writeHeapSnapshot(path, options) { return require('bun/heap_snapshot').writeHeapSnapshot(path, options); },
    get Serializer() { return require('internal/v8_serdes').Serializer; },
    get Deserializer() { return require('internal/v8_serdes').Deserializer; },
    get DefaultSerializer() { return require('internal/v8_serdes').DefaultSerializer; },
    get DefaultDeserializer() { return require('internal/v8_serdes').DefaultDeserializer; },
    getCppHeapStatistics: () => ({ committed_size_bytes: 0, resident_size_bytes: 0, used_size_bytes: 0, space_statistics: [], type_names: [], detail_level: 'detailed' }),
    // The engine tells nothing about a promise's life.
    promiseHooks: { createHook: unavailable('promiseHooks.createHook'), onInit: unavailable('promiseHooks.onInit'), onBefore: unavailable('promiseHooks.onBefore'),
        onAfter: unavailable('promiseHooks.onAfter'), onSettled: unavailable('promiseHooks.onSettled') },
    setHeapSnapshotNearHeapLimit(limit) {},
    /// The collector reports no single collections: the list is empty.
    GCProfiler: class GCProfiler {
        #start;
        start() { if (this.#start === undefined) this.#start = Date.now(); }
        stop() {
            if (this.#start === undefined) return;
            const out = { version: 1, startTime: this.#start, endTime: Date.now(), statistics: [] };
            this.#start = undefined;
            return out;
        }
    },
    takeCoverage() {},
    stopCoverage() {},
};
