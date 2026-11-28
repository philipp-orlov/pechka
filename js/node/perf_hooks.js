// node:perf_hooks: the global performance, PerformanceObserver (marks and measures), histograms and
// monitorEventLoopDelay (sampled with a timer).
'use strict';

const kTypes = ['mark', 'measure'];
const observers = new Set();

class PerformanceObserverEntryList {
    constructor(list) { this._list = list; }
    getEntries() { return this._list.slice(); }
    getEntriesByType(type) { return this._list.filter((e) => e.entryType === type); }
    getEntriesByName(name, type) { return this._list.filter((e) => e.name === name && (type === undefined || e.entryType === type)); }
}

class PerformanceObserver {
    constructor(callback) {
        if (typeof callback !== 'function') throw new TypeError('The "callback" argument must be of type function');
        this._callback = callback;
        this._types = new Set();
        this._buffer = [];
        this._scheduled = false;
    }
    static get supportedEntryTypes() { return kTypes.slice(); }
    observe(options = {}) {
        const types = options.entryTypes || (options.type ? [options.type] : []);
        for (const t of types) if (kTypes.includes(t)) this._types.add(t);
        if (this._types.size) observers.add(this);
    }
    disconnect() { observers.delete(this); this._types.clear(); }
    takeRecords() { const b = this._buffer; this._buffer = []; return b; }
    _queue(entry) {
        this._buffer.push(entry);
        if (this._scheduled) return;
        this._scheduled = true;
        setImmediate(() => {
            this._scheduled = false;
            const list = this.takeRecords();
            if (list.length) this._callback(new PerformanceObserverEntryList(list), this);
        });
    }
}

// Entries made through performance.mark and measure reach the observers.
const performance = globalThis.performance;
for (const method of ['mark', 'measure']) {
    const original = performance[method];
    if (original._observed) continue;
    const wrapped = function (...args) {
        const entry = original.apply(performance, args);
        for (const o of observers) if (o._types.has(entry.entryType)) o._queue(entry);
        return entry;
    };
    wrapped._observed = true;
    performance[method] = wrapped;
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

const constants = { NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1, NODE_PERFORMANCE_GC_INCREMENTAL: 8, NODE_PERFORMANCE_GC_WEAKCB: 16, NODE_PERFORMANCE_GC_FLAGS_FORCED: 4 };

module.exports = {
    performance, PerformanceObserver, PerformanceObserverEntryList, PerformanceEntry: globalThis.PerformanceEntry,
    PerformanceMark: globalThis.PerformanceMark, PerformanceMeasure: globalThis.PerformanceMeasure,
    createHistogram, monitorEventLoopDelay, constants,
};
