import { test, expect, vi, describe, beforeEach, aroundEach, onTestFailed, onTestFinished, assertType, expectTypeOf } from 'vitest';
import { add, Greeter, list, nested } from './math';
import dflt from './math';
const mocks = vi.hoisted(() => ({ add: vi.fn(() => 42) }));
const kName = 'K';
vi.mock('./math', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, add: mocks.add, k: kName };
});
vi.mock('./auto');
vi.mock(import('./spied'), { spy: true });
import * as auto from './auto';
import { twice, once } from './spied';
import * as M from './math';
import { user } from './user';
test('factory', () => { expect(add(1, 2)).toBe(42); expect(mocks.add).toHaveBeenCalledWith(1, 2); expect((M as any).k).toBe('K'); expect(new Greeter().hi()).toBe('hi'); });
test('through another module', () => { expect(user()).toBe(42); });
test('automock', () => {
  expect(auto.fn(1)).toBeUndefined(); expect(auto.fn).toHaveBeenCalledWith(1); expect(auto.arr).toEqual([]); expect(auto.num).toBe(5);
  expect(auto.obj.deep.f()).toBeUndefined(); const c = new auto.C(); expect(c.m()).toBeUndefined(); expect(vi.isMockFunction(c.m)).toBe(true);
});
test('spy', () => { expect(twice(4)).toBe(8); expect(twice).toHaveBeenCalledTimes(1); });
test('importActual', async () => { const a = await vi.importActual<any>('./math'); expect(a.add(1, 2)).toBe(3); const m = await vi.importMock<any>('./other'); expect(m.other()).toBeUndefined(); });
test('doMock', async () => {
  vi.doMock('./other', () => ({ other: () => 'mocked' }));
  expect((await import('./other')).other()).toBe('mocked');
  vi.doUnmock('./other');
  expect((await import('./other')).other()).toBe('real');
  { using _ = vi.doMock('./other', () => ({ other: () => 'm2' })); expect((await import('./other')).other()).toBe('m2'); }
  expect((await import('./other')).other()).toBe('real');
});
test('missing export', async () => {
  vi.doMock('./other', () => ({ a: 1 }));
  const m: any = await import('./other');
  expect(() => m.zz).toThrow('No "zz" export is defined on the "./other" mock');
  vi.doUnmock('./other');
});
test('resetModules', async () => {
  const a = await import('./state'); a.inc(); expect(a.count()).toBe(1);
  vi.resetModules(); const b = await import('./state'); expect(b.count()).toBe(0); expect(b).not.toBe(a);
});
test('builtin', async () => {
  vi.doMock('node:fs', () => ({ readFileSync: () => 'fake', default: {} }));
  expect((await import('node:fs')).readFileSync('x')).toBe('fake'); vi.doUnmock('node:fs');
  expect((await import('node:fs')).existsSync('/')).toBe(true);
});
test('env', () => { vi.stubEnv('FOO', 'bar'); expect(process.env.FOO).toBe('bar'); expect(import.meta.env.FOO).toBe('bar'); vi.unstubAllEnvs(); expect(process.env.FOO).toBeUndefined(); expect(import.meta.env.MODE).toBe('test'); });
test('global', () => { vi.stubGlobal('zork', 5); expect((globalThis as any).zork).toBe(5); vi.unstubAllGlobals(); expect('zork' in globalThis).toBe(false); });
test('waitFor', async () => { let n = 0; await vi.waitFor(() => { if (++n < 3) throw new Error('no'); }, { interval: 1 }); expect(n).toBe(3); expect(await vi.waitUntil(() => n++ > 5 && 'y', { interval: 1 })).toBe('y'); });
test('timers', async () => { vi.useFakeTimers(); const f = vi.fn(); setTimeout(f, 1000); await vi.advanceTimersByTimeAsync(1000); expect(f).toHaveBeenCalledOnce(); vi.useRealTimers(); });
test('ctx', ({ task, expect, skip }) => { expect(task.name).toBe('ctx'); });
test('skipped', ({ skip }) => { skip(); });
assertType<string>('a'); expectTypeOf('a').toBeString();
