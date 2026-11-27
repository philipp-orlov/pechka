import { test, expect } from 'bun:test';
test('passes', () => expect(true).toBeTruthy());
test('fails', () => expect({ a: 1 }).toEqual({ a: 2 }));
