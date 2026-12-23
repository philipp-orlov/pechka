// node:perf_hooks: the global performance and its classes (web/performance), histograms and monitorEventLoopDelay
// (sampled with a timer).
'use strict';

const web = require('web/performance');
const { performance } = web;

function eventLoopUtilization(utilization1, utilization2) { return { idle: 0, active: 0, utilization: 0 }; }
/// (No 'function' entries are made: the function runs as it is, under node's name for it.)
function timerify(fn) {
    const wrapped = function (...args) { return new.target ? new fn(...args) : fn.apply(this, args); };
    Object.defineProperty(wrapped, 'name', { value: 'timerified ' + fn.name });
    Object.defineProperty(wrapped, 'length', { value: fn.length });
    return wrapped;
}
class PerformanceNodeTiming {
    constructor(origin = 0, idleTime = 0, loopStart = 0, loopExit = 0) {
        this.v8Start = origin;
        this.nodeStart = origin;
        this.environment = origin;
        this.bootstrapComplete = origin;
        this.idleTime = idleTime;
        this.loopStart = loopStart;
        this.loopExit = loopExit;
    }
    get name() { return 'node'; }
    get entryType() { return 'node'; }
    get startTime() { return this.nodeStart; }
    get duration() { return native.now(); }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        return 'PerformanceNodeTiming ' + inspect({ name: this.name, entryType: this.entryType, startTime: this.startTime, duration: this.duration,
            bootstrapComplete: this.bootstrapComplete, environment: this.environment, idleTime: this.idleTime, loopExit: this.loopExit,
            loopStart: this.loopStart, nodeStart: this.nodeStart, v8Start: this.v8Start }, options);
    }
}
// node's additions to performance: on its prototype, once this module is loaded. (nodeTiming has the values Bun gives:
// the time origin for the milestones of the start.)
for (const [name, value] of [['eventLoopUtilization', eventLoopUtilization], ['timerify', timerify], ['nodeTiming', new PerformanceNodeTiming(performance.timeOrigin, 1, 1, -1)]]) {
    Object.defineProperty(web.Performance.prototype, name, { value, writable: true, configurable: true });
}

/// Counts values in the buckets of an HDR histogram, as node: a bucket's values have their first `figures` digits in common.
class RecordableHistogram {
    constructor({ figures = 3 } = {}) {
        this._bits = Math.ceil(Math.log2(2 * 10 ** figures)) - 1;
        this.reset();
    }
    reset() { this._counts = new Map(); this.count = 0; this.exceeds = 0; }  // the lowest value of a bucket -> how many
    _size(v) { return 2 ** Math.max(0, Math.floor(Math.log2(v)) - this._bits); }
    _add(v, count) {
        const low = v - v % this._size(v);
        this._counts.set(low, (this._counts.get(low) || 0) + count);
        this.count += count;
    }
    record(v) {
        const n = Number(v);
        if (!(n >= 1)) throw new RangeError('The value of "val" is out of range. It must be >= 1 && <= 9007199254740991.');
        this._add(Math.floor(n), 1);
    }
    recordDelta() {
        const now = process.hrtime.bigint();
        if (this._last !== undefined) this.record(Number(now - this._last) || 1);
        this._last = now;
    }
    _sorted() { return [...this._counts].sort((a, b) => a[0] - b[0]); }
    _high(low) { return low + this._size(low) - 1; }
    get min() { return this.count ? Math.min(...this._counts.keys()) : 9223372036854776000; }
    get max() { return this.count ? this._high(Math.max(...this._counts.keys())) : 0; }
    /// The sum of f(the middle of a bucket) over the values.
    _sum(f) {
        let sum = 0;
        for (const [low, count] of this._counts) sum += count * f(low + Math.floor(this._size(low) / 2));
        return sum;
    }
    get mean() { return this._sum((v) => v) / this.count; }
    get stddev() {
        const mean = this.mean;
        return Math.sqrt(this._sum((v) => (v - mean) ** 2) / this.count);
    }
    percentile(p) {
        let left = Math.max(1, Math.floor((p / 100) * this.count + 0.5));
        for (const [low, count] of this._sorted()) if ((left -= count) <= 0) return this._high(low);
        return 0;
    }
    /// The percentiles 0, 50, 75, 87.5, ... until the last bucket, and 100.
    get percentiles() {
        const out = new Map(), buckets = this._sorted();
        let p = 0, at = 0, low = 0, seen = 0;
        while (seen < this.count) {
            while (at === 0 || (100 * seen) / this.count < p) {
                low = buckets[at][0];
                seen += buckets[at++][1];
            }
            out.set(p, low);
            p += 100 / 2 ** (Math.floor(Math.log2(100 / (100 - p))) + 1);
        }
        return out.set(100, low);
    }
    get minBigInt() { return BigInt(this.min); }
    get maxBigInt() { return BigInt(this.max); }
    get countBigInt() { return BigInt(this.count); }
    add(other) { for (const [low, count] of other._counts) this._add(low, count); }
}
const createHistogram = (options) => new RecordableHistogram(options);

class IntervalHistogram extends RecordableHistogram {
    constructor(resolution) { super(); this._resolution = resolution; this._timer = null; }
    enable() {
        if (this._timer) return false;
        this._timer = setInterval(() => this.recordDelta(), this._resolution);  // the time between two samples
        if (this._timer.unref) this._timer.unref();
        return true;
    }
    disable() {
        if (!this._timer) return false;
        clearInterval(this._timer);
        this._timer = null;
        return true;
    }
}
const monitorEventLoopDelay = (options = {}) => new IntervalHistogram(options.resolution || 10);

const constants = {
    NODE_PERFORMANCE_ENTRY_TYPE_DNS: 4, NODE_PERFORMANCE_ENTRY_TYPE_GC: 0, NODE_PERFORMANCE_ENTRY_TYPE_HTTP: 1,
    NODE_PERFORMANCE_ENTRY_TYPE_HTTP2: 2, NODE_PERFORMANCE_ENTRY_TYPE_NET: 3, NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
    NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32, NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2,
    NODE_PERFORMANCE_GC_FLAGS_FORCED: 4, NODE_PERFORMANCE_GC_FLAGS_NO: 0, NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64,
    NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8, NODE_PERFORMANCE_GC_INCREMENTAL: 8, NODE_PERFORMANCE_GC_MAJOR: 4,
    NODE_PERFORMANCE_GC_MINOR: 1, NODE_PERFORMANCE_GC_WEAKCB: 16, NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE: 7,
    NODE_PERFORMANCE_MILESTONE_ENVIRONMENT: 2, NODE_PERFORMANCE_MILESTONE_LOOP_EXIT: 6, NODE_PERFORMANCE_MILESTONE_LOOP_START: 5,
    NODE_PERFORMANCE_MILESTONE_NODE_START: 3, NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
    NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1, NODE_PERFORMANCE_MILESTONE_V8_START: 4,
};

module.exports = {
    performance, Performance: web.Performance, PerformanceEntry: web.PerformanceEntry, PerformanceMark: web.PerformanceMark,
    PerformanceMeasure: web.PerformanceMeasure, PerformanceNodeTiming, PerformanceObserver: web.PerformanceObserver,
    PerformanceObserverEntryList: web.PerformanceObserverEntryList, PerformanceResourceTiming: web.PerformanceResourceTiming,
    constants, createHistogram, eventLoopUtilization, monitorEventLoopDelay, timerify,
};
