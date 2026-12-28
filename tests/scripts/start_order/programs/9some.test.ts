import { describe, expect, test } from 'bun:test';
describe('some', () => {
    test('one', () => { expect({ a: 1 }).toEqual({ a: 1 }); expect([1]).toContain(1); });
    test('two', async () => { await Bun.sleep(1); expect(() => { throw new Error('x'); }).toThrow('x'); });
});
