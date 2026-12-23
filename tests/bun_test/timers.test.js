// Fake timers: what is faked, the functions that move the clock, a clock that moves on its own.
import { test, expect, jest, vi, beforeEach, afterEach, setSystemTime } from 'bun:test';
afterEach(() => { jest.useRealTimers(); });
test('the clock and the timers', () => {
  jest.useFakeTimers({ now: 1000 });
  const log = [];
  setTimeout(() => log.push(['t', Date.now()]), 50); const i = setInterval(() => { log.push(['i', Date.now()]); if (log.length > 3) clearInterval(i); }, 20);
  expect(jest.getTimerCount()).toBe(2);
  jest.advanceTimersByTime(100);
  expect(log).toEqual([['i', 1020], ['i', 1040], ['t', 1050], ['i', 1060]]);
  expect(jest.isFakeTimers()).toBe(true);
});
test('async functions let promises run', async () => {
  vi.useFakeTimers();
  const log = [];
  (async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 1000)); log.push(i); } })();
  await vi.advanceTimersByTimeAsync(2500); expect(log).toEqual([0, 1]);
  await vi.runAllTimersAsync(); expect(log).toEqual([0, 1, 2]);
});
test('toFake and doNotFake', () => {
  const real = setTimeout;
  vi.useFakeTimers({ toFake: ['Date'], now: 5 }); expect(setTimeout).toBe(real); expect(Date.now()).toBe(5);
  vi.useFakeTimers({ doNotFake: ['Date'] }); expect(setTimeout).not.toBe(real); expect(Date.now()).toBeGreaterThan(1e12);
});
test('shouldAdvanceTime', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 });
  await new Promise((r) => setTimeout(r, 4));
});
test('next, last, ticks', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'nextTick', 'queueMicrotask', 'Date'], now: 0 });
  const f = vi.fn(); setTimeout(f, 10, 'a'); setTimeout(f, 30, 'b'); process.nextTick(f, 'tick'); queueMicrotask(() => f('micro'));
  vi.runAllTicks(); vi.advanceTimersToNextTimer(); expect(Date.now()).toBe(10); vi.runOnlyPendingTimers();
  expect(f.mock.calls).toEqual([['tick'], ['micro'], ['a'], ['b']]);
});
test('system time', () => {
  vi.setSystemTime(new Date('2020-01-01')); expect(new Date().getFullYear()).toBe(2020); expect(vi.getMockedSystemTime()).toEqual(new Date('2020-01-01')); expect(vi.getRealSystemTime()).toBeGreaterThan(1.7e12);
  setSystemTime(); expect(vi.getMockedSystemTime()).toBe(null);
});
test('Bun.sleep', async () => { vi.useFakeTimers(); let done = false; const p = Bun.sleep(1e6).then(() => { done = true; }); vi.advanceTimersByTime(1e6); await p; expect(done).toBe(true); });
