// The matchers that Bun 1.5 added, soft and polled assertions, testers, serializers, and promises that nobody awaits.
import { test, expect, jest, vi, mock } from 'bun:test';
const failure = (f) => { try { f(); } catch (e) { return e.message; } return 'did not fail'; };
test('calls and their order', () => {
  const a = mock(), b = mock();
  a(1); b(2);
  expect(a).toHaveBeenCalledBefore(b); expect(b).toHaveBeenCalledAfter(a); expect(a).not.toHaveBeenCalledAfter(b);
  expect(a).toHaveBeenCalledExactlyOnceWith(1);
  expect(failure(() => expect(a).toHaveBeenCalledExactlyOnceWith(2))).toContain('toHaveBeenCalledExactlyOnceWith');
});
test('what promises of a mock resolved to', async () => {
  const f = mock(async (x) => { if (x < 0) throw new Error('neg'); return x; });
  await f(1); await f(2); await f(-1).catch(() => {});
  expect(f).toHaveResolved(); expect(f).toHaveResolvedTimes(2); expect(f).toHaveResolvedWith(1); expect(f).toHaveNthResolvedWith(2, 2); expect(f).not.toHaveLastResolvedWith(2);
});
test('toBeOneOf, toSatisfy, toBeNil', () => { expect(2).toBeOneOf([1, 2]); expect(3).toSatisfy((x) => x % 2 === 1); expect({ a: 3 }).toEqual({ a: expect.toSatisfy((x) => x > 2) }); expect(null).toBeNil(); });
test('soft', () => {
  expect.soft(1).toBe(1);
});
test('poll', async () => { let n = 0; await expect.poll(() => ++n, { interval: 1 }).toBe(4); expect(n).toBe(4); });
test('own equality', () => {
  class Money { constructor(n, note) { this.n = n; this.note = note; } }
  expect.addEqualityTesters([(a, b) => (a instanceof Money && b instanceof Money ? a.n === b.n : undefined)]);
  expect({ m: new Money(1, 'x') }).toEqual({ m: new Money(1, 'y') });
  expect(new Money(1)).not.toEqual(new Money(2));
});
test('serializers', () => {
  expect.addSnapshotSerializer({ test: (v) => v instanceof Set, serialize: (v) => `set of ${v.size}` });
  expect(new Set([1, 2])).toMatchInlineSnapshot(`set of 2`);
});
test('a file snapshot', async () => { await expect('text\n').toMatchFileSnapshot('./__snapshots__/text.txt'); });
test('extend', async () => {
  expect.extend({ toBeWithin2(v, a, b) { return { pass: v >= a && v <= b, message: () => `${v} is not within ${a} and ${b}` }; }, async toBeLater(v) { return { pass: await v === 1, message: () => 'no' }; } });
  expect(3).toBeWithin2(1, 5); expect({ a: 3 }).toEqual({ a: expect.toBeWithin2(1, 5) }); expect({ a: 9 }).toEqual({ a: expect.not.toBeWithin2(1, 5) });
  expect(failure(() => expect(9).toBeWithin2(1, 5))).toBe('expect(received).toBeWithin2(a, b)\n\n9 is not within 1 and 5');
  await expect(Promise.resolve(1)).toBeLater();
});
test('state', () => { expect(expect.getState().currentTestName).toBe('state'); expect.setState({ mine: 1 }); expect(expect.getState().mine).toBe(1); });
test('expect(promise).resolves without await passes', () => { expect(Promise.resolve(1)).resolves.toBe(1); });
test('and fails its test', () => { expect(Promise.resolve(1)).resolves.toBe(2); });
test('soft failures are all shown', () => { expect.soft(1).toBe(2); expect.soft('a').toBe('b'); console.log('goes on'); });
