import { Database } from 'bun:sqlite';
const db = new Database(':memory:');
console.log(db.prepare('select ? as a, typeof(?) as t').all(10n, 10n), db.query('select $x as a').get({ $x: 9007199254740993n }), db.prepare('select ? as a').values(-5n));
db.run('create table t(a integer)'); db.run('insert into t values (?)', [2n ** 62n]); console.log(db.query('select a, typeof(a) t from t').all());
try { db.prepare('select ? as a').all(2n ** 64n); } catch (e) { console.log(e.name, e.message); }
const d2 = new Database(':memory:', { safeIntegers: true }); console.log(d2.query('select ? as a').get(2n ** 62n));const d3 = new Database(':memory:', { safeIntegers: true }); console.log(d3.query('select -5 as a, ? as b').get(-(2n ** 62n)));
