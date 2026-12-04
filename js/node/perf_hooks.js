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

class RecordableHistogram {
    constructor() { this.reset(); }
    reset() { this._values = []; this.min = 9223372036854776000; this.max = 0; this.mean = NaN; this.stddev = NaN; this.count = 0; this.exceeds = 0; }
    record(v) {
        const n = Number(v);
        if (!(n >= 1)) throw new RangeError('The value of "val" is out of range. It must be >= 1 && <= 9007199254740991.');
        this._values.push(n);
        this.count = this._values.length;
        if (n < this.min) this.min = n;
        if (n > this.max) this.max = n;
        const sum = this._values.reduce((a, b) => a + b, 0);
        this.mean = sum / this.count;
        this.stddev = Math.sqrt(this._values.reduce((a, b) => a + (b - this.mean) ** 2, 0) / this.count);
    }
    recordDelta() {
        const now = process.hrtime.bigint();
        if (this._last !== undefined) this.record(Number(now - this._last) || 1);
        this._last = now;
    }
    percentile(p) {
        if (!this._values.length) return 0;
        const sorted = this._values.slice().sort((a, b) => a - b);
        return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
    }
    get percentiles() {
        const m = new Map();
        for (const p of [0, 50, 75, 87.5, 93.75, 96.875, 98.4375, 99.21875, 100]) if (this.count) m.set(p, this.percentile(p || 0.0001));
        return m;
    }
    get minBigInt() { return BigInt(Math.round(this.min)); }
    get maxBigInt() { return BigInt(Math.round(this.max)); }
    get countBigInt() { return BigInt(this.count); }
    add(other) { for (const v of other._values) this.record(v); }
}
const createHistogram = () => new RecordableHistogram();

class IntervalHistogram extends RecordableHistogram {
    constructor(resolution) { super(); this._resolution = resolution; this._timer = null; }
    enable() {
        if (this._timer) return false;
        let last = process.hrtime.bigint();
        this._timer = setInterval(() => {
            const now = process.hrtime.bigint();
            const late = Number(now - last) - this._resolution * 1e6;
            last = now;
            this.record(Math.max(1, late));
        }, this._resolution);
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
