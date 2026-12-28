// node:perf_hooks: the global performance and its classes (web/performance), histograms and monitorEventLoopDelay
// (sampled with a timer).
'use strict';

const { codes } = require('internal/errors');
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

let addTo;       // (histogram, value, count)
let countsOf;    // (histogram): the lowest value of each bucket -> how many

/// Counts values in the buckets of an HDR histogram, as node: a bucket's values have their first `figures` digits in common.
class Histogram {
    #bits;
    #counts = null;  // the lowest value of a bucket -> how many
    #count = 0;
    constructor({ figures = 3 } = {}) { this.#bits = figures === 3 ? 10 : Math.ceil(Math.log2(2 * 10 ** figures)) - 1; }
    #size(v) { return v < 2 ** this.#bits ? 1 : 2 ** Math.max(0, Math.floor(Math.log2(v)) - this.#bits); }
    #sorted() { return [...countsOf(this)].sort((a, b) => a[0] - b[0]); }
    #high(low) { return low + this.#size(low) - 1; }
    /// The sum of f(the middle of a bucket) over the values.
    #sum(f) {
        let sum = 0;
        for (const [low, count] of countsOf(this)) sum += count * f(low + Math.floor(this.#size(low) / 2));
        return sum;
    }
    get count() { return this.#count; }
    get countBigInt() { return BigInt(this.count); }
    get min() { return this.#count ? Math.min(...countsOf(this).keys()) : 9223372036854776000; }
    get minBigInt() { return this.#count ? BigInt(this.min) : 9223372036854775807n; }
    get max() { return this.#count ? this.#high(Math.max(...countsOf(this).keys())) : 0; }
    get maxBigInt() { return BigInt(this.max); }
    get mean() { return this.#sum((v) => v) / this.#count; }
    get exceeds() { return 0; }
    get exceedsBigInt() { return 0n; }
    get stddev() {
        const mean = this.mean;
        return Math.sqrt(this.#sum((v) => (v - mean) ** 2) / this.#count);
    }
    percentile(p) {
        let left = Math.max(1, Math.floor((p / 100) * this.#count + 0.5));
        for (const [low, count] of this.#sorted()) if ((left -= count) <= 0) return this.#high(low);
        return 0;
    }
    percentileBigInt(p) { return BigInt(this.percentile(p)); }
    /// The percentiles 0, 50, 75, 87.5, ... until the last bucket, and 100.
    get percentiles() {
        const out = new Map(), buckets = this.#sorted();
        let p = 0, at = 0, low = 0, seen = 0;
        while (seen < this.#count) {
            while (at === 0 || (100 * seen) / this.#count < p) {
                low = buckets[at][0];
                seen += buckets[at++][1];
            }
            out.set(p, low);
            p += 100 / 2 ** (Math.floor(Math.log2(100 / (100 - p))) + 1);
        }
        return out.set(100, low);
    }
    get percentilesBigInt() { return new Map([...this.percentiles].map(([p, v]) => [p, BigInt(v)])); }
    reset() {
        this.#counts = null;
        this.#count = 0;
    }
    toJSON() {
        const { count, min, max, mean, exceeds, stddev } = this;
        return { count, min, max, mean, exceeds, stddev, percentiles: Object.fromEntries(this.percentiles) };
    }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options) {
        if (depth < 0) return `[${this.constructor.name}]`;
        const { min, max, mean, exceeds, stddev, count, percentiles } = this;
        return `Histogram ${require('internal/inspect').inspect({ min, max, mean, exceeds, stddev, count, percentiles }, options)}`;
    }
    static {
        countsOf = (h) => h.#counts || (h.#counts = new Map());
        addTo = (h, v, count) => {
            const low = v - v % h.#size(v), counts = countsOf(h);
            counts.set(low, (counts.get(low) || 0) + count);
            h.#count += count;
        };
    }
}
Object.defineProperty(Histogram.prototype, Symbol.toStringTag, { value: 'Histogram', configurable: true });

class RecordableHistogram extends Histogram {
    #last;
    record(v) {
        if (typeof v !== 'bigint') {
            if (typeof v !== 'number') throw codes.ERR_INVALID_ARG_TYPE('val', 'number', v);
            if (!Number.isInteger(v)) throw codes.ERR_OUT_OF_RANGE('val', 'an integer', v);
        }
        if (v < 1 || v > Number.MAX_SAFE_INTEGER) throw codes.ERR_OUT_OF_RANGE('val', '>= 1 && <= 9007199254740991', v);
        addTo(this, Number(v), 1);
    }
    recordDelta() {
        const now = process.hrtime.bigint();
        if (this.#last !== undefined) this.record(Number(now - this.#last) || 1);
        this.#last = now;
    }
    add(other) { for (const [low, count] of countsOf(other)) addTo(this, low, count); }
}
Object.defineProperty(RecordableHistogram.prototype, Symbol.toStringTag, { value: 'RecordableHistogram', configurable: true });
const createHistogram = (options) => new RecordableHistogram(options);

class IntervalHistogram extends RecordableHistogram {
    #resolution;
    #timer = null;
    constructor(resolution) {
        super();
        this.#resolution = resolution;
    }
    enable() {
        if (this.#timer) return false;
        this.#timer = setInterval(() => this.recordDelta(), this.#resolution);  // the time between two samples
        if (this.#timer.unref) this.#timer.unref();
        return true;
    }
    disable() {
        if (!this.#timer) return false;
        clearInterval(this.#timer);
        this.#timer = null;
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
