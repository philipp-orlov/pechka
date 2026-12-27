// Imports read by compiled code: an export that is set again is read again, also through modules that export it further, and
// what a CommonJS or a built-in module has.
import { n, double, bump, other, Box, all } from './fixtures/esm/relive.mjs';
import last, { count, twice } from './fixtures/esm/live.mjs';
import * as ns from './fixtures/esm/relive.mjs';
import cjs, { named } from './fixtures/esm/c.cjs';
import fs, { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const sum = k => { let s = 0; for (let i = 0; i < k; i++) s += double(i) + twice(1) + ns.double(1) + all.twice(1) + n + count; return s; };
console.log(sum(20000), sum(20000), n, count, last());
bump();
console.log(sum(20000), n, count, ns.n, ns.count, all.count, last());
other(x => x + 1);
console.log(sum(20000), double(5), ns.twice(5));
other(x => -x);
console.log(sum(20000), sum(20000));
const make = k => { let b; for (let i = 0; i < k; i++) b = new Box(i); return b.v; };
console.log(make(20000), Object.keys(ns).sort().join());
const read = k => { let r; for (let i = 0; i < k; i++) r = named; return r; };
console.log(read(20000) === cjs.named, typeof read(20000));
const exists = k => { let c = 0; for (let i = 0; i < k; i++) c += existsSync('/') ? 1 : 0; return c; };
console.log(exists(5000));
const was = fs.existsSync;
fs.existsSync = () => false;
syncBuiltinESMExports();
console.log(exists(5000), existsSync === fs.existsSync);
fs.existsSync = was;
syncBuiltinESMExports();
console.log(exists(5000));
