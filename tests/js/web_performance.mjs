// performance and its classes; PerformanceObserver; node:perf_hooks.
import * as ph from 'node:perf_hooks';
import util from 'node:util';
const d = (o) => Object.getOwnPropertyNames(o).sort().map((k) => { const x = Object.getOwnPropertyDescriptor(o, k); return k + ':' + (x.get ? 'get' + (x.set ? 'set' : '') : typeof x.value === 'function' ? 'fn' + x.value.length + '/' + x.value.name : typeof x.value) + (x.enumerable ? 'E' : '') + (x.writable ? 'W' : '') + (x.configurable ? 'C' : ''); }).join(' ');
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name + ': ' + e.message + ' | ' + e.name + ' ' + e.code; } };
const wait = () => new Promise((r) => setTimeout(r, 10));
for (const n of ['Performance', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'PerformanceObserver', 'PerformanceObserverEntryList', 'PerformanceResourceTiming', 'PerformanceServerTiming', 'PerformanceTiming']) {
  const C = globalThis[n];
  console.log(n, C.length, Object.getPrototypeOf(C.prototype).constructor.name, C.prototype[Symbol.toStringTag]);
  console.log(' proto', d(C.prototype));
  console.log(' new:', tr(() => { new C(); return 'ok'; }));
}
console.log('performance own:', d(performance), Object.getPrototypeOf(performance) === Performance.prototype, performance instanceof EventTarget, String(performance));
console.log(typeof performance.timeOrigin, typeof performance.now(), performance.now() < 60000, Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 1000);
console.log(JSON.stringify(performance.toJSON()).replace(/\d{10,}(\.\d+)?/g, 'T'), performance.timing === performance.timing, performance.timing.constructor.name);

// marks
console.log(tr(() => performance.mark()), '|', tr(() => performance.mark('x', { startTime: -1 })), '|', tr(() => performance.mark('x', { startTime: 'a' })));
const m = performance.mark('a', { startTime: 5, detail: { x: 1 } });
console.log(m, m instanceof PerformanceMark, m instanceof PerformanceEntry, Object.keys(m), JSON.stringify(m), m.detail, String(m));
const m2 = new PerformanceMark('b', { startTime: 10 });
console.log(JSON.stringify(m2), performance.getEntries().length, m2.detail, performance.mark(5).name, performance.mark('now').startTime > 0);
performance.clearMarks('5'); performance.clearMarks('now');
const detail = { a: 1 }; const withDetail = performance.mark('det', { startTime: 6, detail });
console.log(withDetail.detail === detail, withDetail.detail === withDetail.detail, tr(() => performance.mark('fn', { detail: () => {} })), performance.mark('undef', { startTime: 7, detail: undefined }).detail, performance.mark('opt', null).detail);
performance.clearMarks('opt');
performance.mark('c', { startTime: 20 });

// measures
const me = performance.measure('ab', 'a', 'c');
console.log(me, JSON.stringify(me), me instanceof PerformanceMeasure, me.detail);
console.log(JSON.stringify(performance.measure('opt', { start: 8, end: 9, detail: [1] })), JSON.stringify(performance.measure('dur', { start: 'det', duration: 3 })), JSON.stringify(performance.measure('dur2', { end: 30, duration: 3 })));
console.log(tr(() => performance.measure()), '|', tr(() => performance.measure('m', 'nope')), '|', tr(() => performance.measure('bad', { start: 1, end: 2, duration: 3 })), '|', tr(() => performance.measure('bad', { start: 1 }, 'c')), '|', tr(() => performance.measure('x', { start: -5, end: 3 })), '|', tr(() => performance.measure('x', 'a', 'nope')), '|', tr(() => performance.measure('x', { end: 'nope' })), '|', tr(() => performance.measure('x', 3, 'c')));
const open = performance.measure('open', { detail: 1 });
console.log(open.startTime, open.duration > 0, open.detail, performance.measure('from-c', 'c').startTime, performance.measure('to-c', null, 'c').duration, performance.measure('back', { start: 'c', end: 'a' }).duration);
performance.clearMeasures('open'); performance.clearMeasures('from-c');
console.log(performance.getEntries().map((e) => e.entryType + ':' + e.name + '@' + e.startTime).join(' '));
console.log(performance.getEntriesByName('a').length, performance.getEntriesByName('a', 'measure').length, performance.getEntriesByName('opt', 'measure').length, performance.getEntriesByType('measure').map((e) => e.name).join(), performance.getEntriesByType('zzz'));
console.log(performance.clearMarks('a'), performance.getEntriesByType('mark').map((e) => e.name).join(), performance.clearMeasures(), performance.getEntries().map((e) => e.name).join(), performance.clearMarks(), performance.getEntries().length);
console.log(performance.setResourceTimingBufferSize(10), performance.clearResourceTimings(), performance.onresourcetimingbufferfull, tr(() => { performance.onresourcetimingbufferfull = 5; return performance.onresourcetimingbufferfull; }));

// PerformanceObserver
console.log(PerformanceObserver.supportedEntryTypes, Object.isFrozen(PerformanceObserver.supportedEntryTypes), PerformanceObserver.supportedEntryTypes === PerformanceObserver.supportedEntryTypes);
const po = new PerformanceObserver((list, obs) => { console.log('callback', list.constructor.name, list.getEntries().map((e) => e.name).join(), list.getEntriesByType('mark').length, list.getEntriesByName('o3').length, list.getEntriesByName('o3', 'measure').length, obs === po); });
console.log(tr(() => po.observe()), '|', tr(() => po.observe({})), '|', tr(() => po.observe({ entryTypes: ['mark'], type: 'mark' })), '|', tr(() => po.observe({ entryTypes: ['zzz'] })), '|', tr(() => new PerformanceObserver()), '|', tr(() => new PerformanceObserver(1)));
po.observe({ entryTypes: ['mark', 'measure'] });
performance.mark('o1', { startTime: 1 }); performance.mark('o2', { startTime: 2 }); performance.measure('om', { start: 1, end: 2 });
console.log('sync', po.takeRecords().map((e) => e.name).join());
performance.mark('o3', { startTime: 3 });
await wait();
console.log(tr(() => po.observe({ type: 'mark' })), po.observe({ entryTypes: ['measure'] }));
performance.mark('unseen', { startTime: 4 }); performance.measure('seen', { start: 4, end: 5 });
await wait();
po.disconnect(); performance.mark('o4', { startTime: 6 });
await wait();
const po2 = new PerformanceObserver((list) => console.log('buffered', list.getEntries().map((e) => e.name).join()));
console.log(po2.observe({ type: 'mark', buffered: true }), tr(() => po2.observe({ entryTypes: ['mark'] })), po2.observe({ type: 'measure' }));
await wait(); console.log(po2.disconnect(), po2.takeRecords());
const order = []; const po4 = new PerformanceObserver(() => order.push('observer')); po4.observe({ type: 'mark' });
performance.mark('ord'); queueMicrotask(() => order.push('micro')); setTimeout(() => order.push('timeout'), 0);
await wait(); console.log(order.join(' ')); po4.disconnect();
console.log(util.inspect(performance.getEntriesByName('o1')[0]), util.inspect(performance.getEntriesByName('om')[0]));

// node:perf_hooks
console.log(Object.keys(ph).sort().join(' '));
console.log(ph.performance === performance, ph.PerformanceEntry === PerformanceEntry, ph.Performance === Performance, ph.PerformanceMark === PerformanceMark, ph.PerformanceMeasure === PerformanceMeasure, ph.PerformanceResourceTiming === PerformanceResourceTiming, ph.PerformanceObserverEntryList === PerformanceObserverEntryList);
console.log(ph.constants, typeof ph.monitorEventLoopDelay, typeof ph.createHistogram);
console.log(typeof performance.eventLoopUtilization, typeof performance.timerify, Object.keys(performance.nodeTiming).sort().join(), performance.nodeTiming === performance.nodeTiming, performance.nodeTiming.name, performance.nodeTiming.startTime === performance.timeOrigin, d(performance));
console.log(ph.eventLoopUtilization.length, ph.timerify.length, ph.eventLoopUtilization(), Object.keys(new ph.PerformanceNodeTiming()).sort().join(), new ph.PerformanceNodeTiming().startTime);
function f(a) { return a + 1; } const tf = ph.timerify(f); console.log(tf(1), tf.name, tf.length, tf === f);
