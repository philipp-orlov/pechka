// jest.mock and mock.module: hoisting, __mocks__, requireActual and the like.
import { test, expect, jest, mock } from 'bun:test';
import { add } from './sum.js';
import { manual } from './manual.js';
import { late } from './late.js';
const answer = 42;
jest.mock('./sum.js', () => ({ add: jest.fn(() => answer), __esModule: true }));
jest.mock('./manual.js');
test('hoisted', () => { expect(add(1, 2)).toBe(42); expect(add).toHaveBeenCalledWith(1, 2); });
test('__mocks__', () => { expect(manual()).toBe('from __mocks__'); });
test('requireActual, requireMock', () => {
  expect(jest.requireActual('./sum.js').add(1, 2)).toBe(3);
  expect(jest.requireMock('./sum.js').add).toBe(add);
  const m = jest.createMockFromModule('./late.js');
  expect(m.late()).toBeUndefined();
});
test('doMock changes what is imported', () => {
  expect(late()).toBe('real');
  jest.doMock('./late.js', () => ({ late: () => 'mocked' }));
  expect(late()).toBe('mocked');
  jest.unmock('./late.js');
  expect(late()).toBe('real');
});
test('mock.module with the original', async () => {
  await mock.module('./late.js', async (importOriginal) => { const m = await importOriginal(); return { late: () => m.late() + '!' }; });
  expect(late()).toBe('real!');
});
test('resetModules calls the factory again', () => {
  const before = require('./sum.js');
  jest.resetModules();
  expect(require('./sum.js')).not.toBe(before);
});
test('spies', () => {
  const o = { f: () => 1, get g() { return 2; } };
  const f = jest.spyOn(o, 'f').mockReturnValue(5), g = jest.spyOn(o, 'g', 'get').mockReturnValue(6);
  expect([o.f(), o.g]).toEqual([5, 6]);
  jest.restoreAllMocks();
  expect([o.f(), o.g]).toEqual([1, 2]);
  expect(f).toHaveBeenCalledTimes(0);
});
