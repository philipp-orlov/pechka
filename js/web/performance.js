// performance and its classes: the user timing marks and measures, PerformanceObserver, and the timing classes that
// have no data here (PerformanceTiming, PerformanceResourceTiming, PerformanceServerTiming).
'use strict';

const { EventTarget, DOMException } = require('web/events');

const timeOrigin = Date.now() - native.now();
const kCreate = Symbol('create');
const kFields = Symbol('fields');
const kInspect = Symbol.for('nodejs.util.inspect.custom');

function codeError(message, code) {
    const e = new TypeError(message);
    e.code = code;
    return e;
}
const illegal = () => codeError('Illegal constructor', 'ERR_ILLEGAL_CONSTRUCTOR');
const missing = () => codeError('Not enough arguments', 'ERR_MISSING_ARGS');

/// Getters for `names` on a class's prototype that read the object's fields; with toJSON, enumerable as the standard's.
function fields(C, names, tag) {
    for (const name of names) {
        Object.defineProperty(C.prototype, name, { enumerable: true, configurable: true, get() { return this[kFields][name]; } });
    }
    for (const name of Object.getOwnPropertyNames(C.prototype)) {
        if (name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(C.prototype, name).value === 'function') Object.defineProperty(C.prototype, name, { enumerable: true });
    }
    Object.defineProperty(C.prototype, Symbol.toStringTag, { value: tag, configurable: true });
}

// ---- the entries ----
class PerformanceEntry {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        Object.defineProperty(this, kFields, { value: arguments[1] });
    }
    toJSON() {
        const f = this[kFields];
        return { name: f.name, entryType: f.entryType, startTime: f.startTime, duration: f.duration };
    }
    [kInspect](depth, options, inspect) { return this.constructor.name + ' ' + inspect(this.toJSON(), options); }
}
fields(PerformanceEntry, ['name', 'entryType', 'startTime', 'duration'], 'PerformanceEntry');

/// A mark's or measure's `detail`: a clone, null for none.
function detailOf(options) {
    const detail = options === undefined || options === null ? undefined : options.detail;
    return detail === undefined || detail === null ? null : structuredClone(detail);
}
function detailJSON(f) { return { name: f.name, entryType: f.entryType, startTime: f.startTime, duration: f.duration, detail: f.detail }; }

class PerformanceMark extends PerformanceEntry {
    constructor(name) {
        if (arguments.length === 0) throw missing();
        const options = arguments[1];
        let startTime = native.now();
        if (options !== undefined && options !== null && options.startTime !== undefined) {
            startTime = Number(options.startTime);
            if (!Number.isFinite(startTime)) throw new TypeError('The provided value is non-finite');
            if (startTime < 0) throw new TypeError('Type error');
        }
        super(kCreate, { name: `${name}`, entryType: 'mark', startTime, duration: 0, detail: detailOf(options) });
    }
    get detail() { return this[kFields].detail; }
    toJSON() { return detailJSON(this[kFields]); }
}
Object.defineProperty(PerformanceMark.prototype, 'detail', { enumerable: true });
Object.defineProperty(PerformanceMark.prototype, Symbol.toStringTag, { value: 'PerformanceMark', configurable: true });

class PerformanceMeasure extends PerformanceEntry {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        super(kCreate, arguments[1]);
    }
    get detail() { return this[kFields].detail; }
    toJSON() { return detailJSON(this[kFields]); }
}
Object.defineProperty(PerformanceMeasure.prototype, 'detail', { enumerable: true });
Object.defineProperty(PerformanceMeasure.prototype, Symbol.toStringTag, { value: 'PerformanceMeasure', configurable: true });

class PerformanceResourceTiming extends PerformanceEntry {
    constructor() { throw illegal(); }
    toJSON() { return Object.assign({}, this[kFields]); }
}
fields(PerformanceResourceTiming, ['initiatorType', 'nextHopProtocol', 'workerStart', 'redirectStart', 'redirectEnd', 'fetchStart',
    'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'responseStart',
    'responseEnd', 'transferSize', 'encodedBodySize', 'decodedBodySize', 'serverTiming'], 'PerformanceResourceTiming');

class PerformanceServerTiming {
    constructor() { throw illegal(); }
    toJSON() { return Object.assign({}, this[kFields]); }
}
fields(PerformanceServerTiming, ['name', 'duration', 'description'], 'PerformanceServerTiming');

const kTiming = ['navigationStart', 'unloadEventStart', 'unloadEventEnd', 'redirectStart', 'redirectEnd', 'fetchStart',
    'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'responseStart',
    'responseEnd', 'domLoading', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd', 'domComplete',
    'loadEventStart', 'loadEventEnd'];
/// A page's navigation times: all 0 outside a browser, as in Bun.
class PerformanceTiming {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        const f = {};
        for (const name of kTiming) f[name] = 0;
        Object.defineProperty(this, kFields, { value: f });
    }
    toJSON() { return Object.assign({}, this[kFields]); }
}
fields(PerformanceTiming, kTiming, 'PerformanceTiming');

// ---- the timeline and its observers ----
const marks = [], measures = [];
const observers = new Set();
const byStart = (a, b) => a[kFields].startTime - b[kFields].startTime;

function removeNamed(list, name) {
    if (name === undefined) return void (list.length = 0);
    name = String(name);
    for (let i = list.length - 1; i >= 0; i--) if (list[i][kFields].name === name) list.splice(i, 1);
}
function added(entry) {
    (entry[kFields].entryType === 'mark' ? marks : measures).push(entry);
    for (const o of observers) if (o[kFields].types.has(entry[kFields].entryType)) queue(o, entry);
    return entry;
}
/// A mark's time by its name (the last of that name), or a time given as a number.
function timeOf(mark) {
    if (typeof mark === 'number') {
        if (mark < 0) throw new TypeError('Type error');
        return mark;
    }
    const name = String(mark);
    for (let i = marks.length - 1; i >= 0; i--) if (marks[i][kFields].name === name) return marks[i][kFields].startTime;
    throw new SyntaxError(`No mark named '${name}' exists`);
}

class PerformanceObserverEntryList {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        Object.defineProperty(this, kFields, { value: arguments[1] });
    }
    getEntries() { return this[kFields].slice(); }
    getEntriesByType(type) {
        type = String(type);
        return this[kFields].filter((e) => e[kFields].entryType === type);
    }
    getEntriesByName(name) {
        name = String(name);
        const type = arguments[1];
        return this[kFields].filter((e) => e[kFields].name === name && (type === undefined || e[kFields].entryType === String(type)));
    }
}
fields(PerformanceObserverEntryList, [], 'PerformanceObserverEntryList');

const kTypes = ['mark', 'measure', 'resource'];
function queue(observer, entry) {
    const s = observer[kFields];
    s.buffer.push(entry);
    if (s.scheduled) return;
    s.scheduled = true;
    setImmediate(() => {
        s.scheduled = false;
        if (s.buffer.length === 0) return;
        const list = s.buffer.splice(0).sort(byStart);
        s.callback.call(observer, new PerformanceObserverEntryList(kCreate, list), observer);
    });
}
class PerformanceObserver {
    constructor(callback) {
        if (arguments.length === 0) throw missing();
        if (typeof callback !== 'function') throw codeError("Argument 1 ('callback') to the PerformanceObserver constructor must be a function", 'ERR_INVALID_ARG_TYPE');
        Object.defineProperty(this, kFields, { value: { callback, types: new Set(), buffer: [], scheduled: false, single: undefined } });
    }
    observe() {
        const options = arguments[0];
        const entryTypes = options === undefined || options === null ? undefined : options.entryTypes;
        const type = options === undefined || options === null ? undefined : options.type;
        if (entryTypes === undefined && type === undefined) throw new TypeError('no type or entryTypes were provided');
        if (entryTypes !== undefined && type !== undefined) throw new TypeError('either entryTypes or type must be provided');
        const s = this[kFields];
        const single = type !== undefined;
        if (s.single !== undefined && s.single !== single) throw new DOMException("observer type can't be changed once registered", 'InvalidModificationError');
        s.single = single;
        if (!single) s.types.clear();
        for (const t of single ? [type] : entryTypes) if (kTypes.includes(String(t))) s.types.add(String(t));
        if (s.types.size !== 0) observers.add(this);
        if (single && options.buffered) {
            // What the timeline has of the type: given at once, as Bun does.
            const list = (type === 'mark' ? marks : type === 'measure' ? measures : []).slice().sort(byStart);
            if (list.length !== 0) s.callback.call(this, new PerformanceObserverEntryList(kCreate, list), this);
        }
    }
    disconnect() {
        const s = this[kFields];
        observers.delete(this);
        s.types.clear();
        s.buffer.length = 0;
        s.single = undefined;
    }
    takeRecords() { return this[kFields].buffer.splice(0); }
}
fields(PerformanceObserver, [], 'PerformanceObserver');
Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', { get: () => Object.freeze(kTypes.slice()), enumerable: true, configurable: true });

// ---- performance ----
let timing, bufferFull = null;
class Performance extends EventTarget {
    constructor() {
        if (arguments[0] !== kCreate) throw illegal();
        super();
    }
    get timeOrigin() { return timeOrigin; }
    get timing() { return timing || (timing = new PerformanceTiming(kCreate)); }
    get onresourcetimingbufferfull() { return bufferFull; }
    set onresourcetimingbufferfull(fn) { bufferFull = typeof fn === 'function' ? fn : null; }
    toJSON() { return { timeOrigin, timing: this.timing.toJSON() }; }
    getEntries() { return marks.concat(measures).sort(byStart); }
    getEntriesByType(type) {
        if (arguments.length === 0) throw missing();
        type = String(type);
        return (type === 'mark' ? marks : type === 'measure' ? measures : []).slice().sort(byStart);
    }
    getEntriesByName(name) {
        if (arguments.length === 0) throw missing();
        name = String(name);
        const type = arguments[1] === undefined ? undefined : String(arguments[1]);
        const from = type === undefined ? marks.concat(measures) : type === 'mark' ? marks : type === 'measure' ? measures : [];
        return from.filter((e) => e[kFields].name === name).sort(byStart);
    }
    clearResourceTimings() {}
    setResourceTimingBufferSize(maxSize) {}
    mark(name) {
        if (arguments.length === 0) throw missing();
        return added(new PerformanceMark(name, arguments[1]));
    }
    clearMarks() { removeNamed(marks, arguments[0]); }
    measure(name) {
        if (arguments.length === 0) throw missing();
        const first = arguments[1], endMark = arguments[2];
        let start, end, detail = null;
        if (first !== null && typeof first === 'object') {
            // measure(name, { start, end, duration, detail })
            if (endMark !== undefined) throw new TypeError('Type error');
            if (first.start !== undefined && first.end !== undefined && first.duration !== undefined) throw new TypeError('Type error');
            end = first.end !== undefined ? timeOf(first.end) : first.start !== undefined && first.duration !== undefined ? timeOf(first.start) + Number(first.duration) : native.now();
            start = first.start !== undefined ? timeOf(first.start) : first.duration !== undefined && first.end !== undefined ? end - Number(first.duration) : 0;
            detail = detailOf(first);
        } else {
            // measure(name, startMark, endMark)
            end = endMark === undefined ? native.now() : timeOf(String(endMark));
            start = first === undefined || first === null ? 0 : timeOf(String(first));
        }
        return added(new PerformanceMeasure(kCreate, { name: `${name}`, entryType: 'measure', startTime: start, duration: end - start, detail }));
    }
    clearMeasures() { removeNamed(measures, arguments[0]); }
    markResourceTiming(timingInfo, requestedUrl, initiatorType, global, cacheMode, bodyInfo, responseStatus) {}
}
fields(Performance, [], 'Performance');
for (const name of ['timeOrigin', 'timing', 'onresourcetimingbufferfull']) Object.defineProperty(Performance.prototype, name, { enumerable: true });

const performance = new Performance(kCreate);
performance.now = function now() { return native.now(); };

module.exports = {
    performance, Performance, PerformanceEntry, PerformanceMark, PerformanceMeasure, PerformanceObserver, PerformanceObserverEntryList,
    PerformanceResourceTiming, PerformanceServerTiming, PerformanceTiming,
};
