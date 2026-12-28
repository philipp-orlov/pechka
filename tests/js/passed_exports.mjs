// Names that a module passes on (export { x } from, export *): live, through chains and in a ring of modules.
import { count, more, Box, Kind, fixed, all, n, late, setLate, seen, sep } from './passed_exports/c.mjs';
import * as c from './passed_exports/c.mjs';
import * as ring1 from './passed_exports/ring1.mjs';
import * as ring2 from './passed_exports/ring2.mjs';

const read = () => count + c.count + all.n + seen();
let sum = 0;
for (let i = 0; i < 5000; i++) { sum += read(); if (i % 500 === 0) more(); sum += Kind.X + fixed.deep + new Box().size; }
console.log(sum, count, c.count, n, sep === c.sep);
console.log(late, c.late); setLate('set'); console.log(late, c.late);
console.log(Object.keys(c).sort().join(), 'default' in c);
console.log(ring1.one(), ring2.one(), ring1.two(), ring1.early, ring2.one === ring1.one);
try { c.count = 5; } catch (e) { console.log(e.name); }
console.log((await import('./passed_exports/b.mjs')).count, Reflect.has(c, 'missing'), c.missing);
