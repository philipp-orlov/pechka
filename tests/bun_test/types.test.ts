import { expect, test, describe } from 'bun:test';
interface Point { x: number; y: number }
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
describe.each([1, 2])('scale %d', (k: number) => {
    test('adds', () => expect(add({ x: k, y: 0 }, { x: 1, y: 1 })).toEqual({ x: k + 1, y: 1 }));
});
