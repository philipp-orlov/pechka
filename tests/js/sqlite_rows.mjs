// Rows of bun:sqlite: every type of column, two columns of one name, more columns than an object has room for, a class.
import { Database } from 'bun:sqlite';
const db = new Database(':memory:'); db.run('CREATE TABLE t (a INTEGER, b TEXT, c REAL, d BLOB, e)');
const ins = db.prepare('INSERT INTO t VALUES (?, ?, ?, ?, ?)');
for (let i = 0; i < 3000; i++) ins.run(i * 7 - 50, ['', 'x' + i, 'ä€' + i, null][i % 4], [i / 3, null, -0.0, 1e300][i % 4], i % 2 ? new Uint8Array([i & 255, 1]) : null, [1, 'q', 2.5, null, 9007199254740993n][i % 5]);
const h = x => Bun.hash(JSON.stringify(x, (k, v) => typeof v === 'bigint' ? v + 'n' : v)).toString(16);
const q = db.query('SELECT * FROM t'); console.log(h(q.all()), h(q.all()), h(q.values()), JSON.stringify(q.all()[6]), Object.keys(q.all()[2999]).join());
const dup = db.query('SELECT a, b AS a, c FROM t'); console.log(h(dup.all()), JSON.stringify(dup.all()[1]), h(dup.values()));
const s = new Database(':memory:', { safeIntegers: true }); s.run('CREATE TABLE t (a INTEGER)'); s.run('INSERT INTO t VALUES (9007199254740993), (NULL), (-1)'); console.log(h(s.query('SELECT a, 1.5 AS b FROM t').all()), s.query('SELECT a FROM t').values());
const wide = 'SELECT ' + Array.from({ length: 40 }, (_, i) => `${i} AS c${i}`).join() + ' UNION ALL SELECT ' + Array.from({ length: 40 }, (_, i) => `'v${i}'`).join(); console.log(h(db.query(wide).all()), h(db.query(wide).values()));
class R { get up() { return this.b + '!'; } } console.log(db.query('SELECT b FROM t LIMIT 3').as(R).all().map(r => r.up).join());
console.log(db.query('SELECT * FROM t WHERE 0').all(), Object.getPrototypeOf(q.all()[5]) === Object.prototype);
