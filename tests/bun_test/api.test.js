import { describe, test, it, expect, beforeAll, afterAll, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import { createSecretKey } from 'node:crypto';

const log = [];
beforeAll(() => log.push('beforeAll'));
afterAll(() => log.push('afterAll'));

describe('matchers', () => {
    beforeEach(() => log.push('beforeEach'));
    afterEach(() => log.push('afterEach'));
    test('equality', () => {
        expect(1 + 1).toBe(2);
        expect({ a: [1, { b: 2 }] }).toEqual({ a: [1, { b: 2 }] });
        expect({ a: 1, b: undefined }).toEqual({ a: 1 });
        expect({ a: 1, b: undefined }).not.toStrictEqual({ a: 1 });
        expect(new Map([[1, 2]])).toEqual(new Map([[1, 2]]));
        expect([1, 2, 3]).toContain(2);
        expect([{ x: 1 }]).toContainEqual({ x: 1 });
        expect('hello world').toMatch(/wor/);
        expect({ a: 1, b: { c: 2, d: 3 } }).toMatchObject({ b: { c: 2 } });
        expect({ a: { b: [5, 6] } }).toHaveProperty('a.b[1]', 6);
        expect([1, 2]).toHaveLength(2);
        expect(0.1 + 0.2).toBeCloseTo(0.3);
        expect(null).toBeNull();
        expect(undefined).toBeUndefined();
        expect(NaN).toBeNaN();
        expect(3).toBeGreaterThan(2);
        expect(new Date(0)).toBeInstanceOf(Date);
        expect('x').toBeTypeOf('string');
        expect(createSecretKey(Buffer.from('a'))).toEqual(createSecretKey(Buffer.from('a')));
        expect(createSecretKey(Buffer.from('a'))).not.toEqual(createSecretKey(Buffer.from('b')));
    });
    test('asymmetric', () => {
        expect({ id: 5, name: 'n', tags: ['a', 'b'] }).toEqual({
            id: expect.any(Number), name: expect.stringContaining('n'), tags: expect.arrayContaining(['b']),
        });
        expect({ x: 1, y: 2 }).toEqual(expect.objectContaining({ y: 2 }));
        expect(null).not.toEqual(expect.anything());
    });
    test('throws', () => {
        expect(() => { throw new TypeError('bad thing'); }).toThrow('bad');
        expect(() => { throw new TypeError('bad thing'); }).toThrow(TypeError);
        expect(() => { throw new TypeError('bad thing'); }).toThrow(/thing$/);
        expect(() => {}).not.toThrow();
    });
    test('async', async () => {
        await expect(Promise.resolve(4)).resolves.toBe(4);
        await expect(Promise.reject(new Error('no'))).rejects.toThrow('no');
        await new Promise((r) => setTimeout(r, 5));
    });
    test('done callback', (done) => { setTimeout(() => done(), 1); });
});

describe('mocks', () => {
    test('mock', () => {
        const f = mock((x) => x * 2);
        expect(f(2)).toBe(4);
        f(5);
        expect(f).toHaveBeenCalledTimes(2);
        expect(f).toHaveBeenCalledWith(5);
        expect(f).toHaveBeenLastCalledWith(5);
        expect(f.mock.results[0].value).toBe(4);
        f.mockReturnValueOnce(99);
        expect(f(1)).toBe(99);
        expect(f(1)).toBe(2);
    });
    test('spyOn', () => {
        const obj = { add: (a, b) => a + b };
        const spy = spyOn(obj, 'add');
        expect(obj.add(1, 2)).toBe(3);
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
        expect(obj.add).not.toHaveProperty('mock');
    });
});

describe('each and modifiers', () => {
    test.each([[1, 1, 2], [2, 3, 5]])('add(%i, %i) = %i', (a, b, c) => expect(a + b).toBe(c));
    test.skip('skipped', () => { throw new Error('ran'); });
    test.todo('later');
    test.failing('known bug', () => expect(1).toBe(2));
    it('hooks ran in order', () => {
        expect(log.slice(0, 3)).toEqual(['beforeAll', 'beforeEach', 'afterEach']);
    });
});
