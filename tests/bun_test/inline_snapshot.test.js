// toMatchInlineSnapshot and toThrowErrorMatchingInlineSnapshot against snapshots Bun 1.3.0 wrote into this file.
import { test, expect } from 'bun:test';
test('inline snapshots', () => {
    expect({ a: 1, b: [1, 2], s: 'x' }).toMatchInlineSnapshot(`
      {
        "a": 1,
        "b": [
          1,
          2,
        ],
        "s": "x",
      }
    `);
    expect('multi\nline').toMatchInlineSnapshot(`
      "multi
      line"
    `);
    expect(42).toMatchInlineSnapshot(`42`);
    expect(`back\`tick \${x}`).toMatchInlineSnapshot(`"back\`tick \${x}"`);
    expect(() => { throw new Error('boom'); }).toThrowErrorMatchingInlineSnapshot(`"boom"`);
});
