// bun:sqlite on libsql: queries, parameters, transactions, errors, types, files, read-only.
import { Database } from 'bun:sqlite';
import { rmSync } from "node:fs";
let db = new Database(':memory:');
db.run('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER, score REAL, data BLOB)');
const ins = db.prepare('INSERT INTO users (name, age, score, data) VALUES ($name, $age, $score, $data)');
console.log(ins.run({ $name: 'ada', $age: 36, $score: 9.5, $data: new Uint8Array([1, 2]) }));
console.log(ins.run({ $name: 'bob', $age: null, $score: 1, $data: null }));
console.log(db.query('SELECT * FROM users').all());
console.log(db.query('SELECT name FROM users WHERE id = ?').get(1), db.query('SELECT name FROM users WHERE id = ?1').get(2), db.query('SELECT * FROM users WHERE id = 99').get());
console.log(db.query('SELECT id, name FROM users ORDER BY id').values());
const q = db.query('SELECT count(*) AS n FROM users'); console.log(q.get(), q === db.query('SELECT count(*) AS n FROM users'));
console.log(q.columnNames, db.prepare('SELECT * FROM users WHERE age > ?').paramsCount, String(db.query('SELECT 1 AS x')));
const tx = db.transaction((rows) => { for (const r of rows) ins.run(r); return rows.length; });
console.log(tx([{ $name: 'c', $age: 1, $score: 0, $data: null }, { $name: 'd', $age: 2, $score: 0, $data: null }]), db.query('SELECT count(*) n FROM users').get());
try { db.transaction(() => { ins.run({ $name: 'e', $age: 3, $score: 0, $data: null }); throw new Error('boom'); })(); } catch (e) { console.log('rolled back', e.message, db.query('SELECT count(*) n FROM users').get()); }
console.log(db.inTransaction, typeof db.filename);
for (const row of db.query('SELECT id FROM users WHERE id < 3').iterate()) console.log('iter', row);
class User { greet() { return 'hi ' + this.name; } }
console.log(db.query('SELECT name FROM users WHERE id = 1').as(User).get().greet());
try { db.run('INSERT INTO users (name) VALUES (NULL)'); } catch (e) { console.log(e.name, e.code, e.message); }
try { db.query('SELEC 1'); } catch (e) { console.log(e.name, e.message); }
console.log(db.query('SELECT 1 + 1 AS two, \'x\' || \'y\' AS s, 1.5 AS r, NULL AS n, x\'0102\' AS b').get());
const big = new Database(':memory:', { safeIntegers: true }); console.log(big.query('SELECT 9007199254740993 AS v').get());
console.log(db.exec('UPDATE users SET age = age + 1 WHERE age IS NOT NULL'));
console.log(db.query('SELECT changes() AS c, last_insert_rowid() AS r').get());
db.close(); console.log('closed');


const file = require('node:os').tmpdir() + '/pechka-sqlite-test-' + process.pid + '.db';
rmSync(file, { force: true });
db = new Database(file, { create: true });
db.run('CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)');
db.run('CREATE TABLE u (id INTEGER PRIMARY KEY, k TEXT REFERENCES t(k), note TEXT)');
db.run("INSERT INTO t VALUES ('a', 1), ('b', 2)");
try { db.run("INSERT INTO t VALUES ('a', 3)"); } catch (e) { console.log(e.code, e.message); }
db.query('INSERT INTO u (k, note) VALUES (?, ?)').run('a', 'first');
db.query('INSERT INTO u (k, note) VALUES (?, ?)').run('b', 'second');
console.log(db.query('SELECT t.k, t.v, u.note FROM t JOIN u ON u.k = t.k ORDER BY t.v DESC').all());
console.log(db.query('SELECT k, count(*) AS n, sum(v) AS s FROM t GROUP BY k HAVING n > 0').values());
db.close();
db = new Database(file, { readonly: true });
console.log(db.query('SELECT count(*) AS n FROM t').get());
try { db.run("INSERT INTO t VALUES ('z', 9)"); } catch (e) { console.log(e.name, e.code); }
db.close();
try { new Database('/tmp/does-not-exist-dir/x.db', { create: false, readonly: true }); } catch (e) { console.log(e.name, e.code); }
const m = new Database();
m.run("CREATE TABLE x (a, b)"); const ins2 = m.prepare("INSERT INTO x VALUES (?1, ?2)"); ins2.run(1, "s"); ins2.run(2.5, null); console.log(m.query("SELECT a, b, typeof(a) t FROM x").all());
rmSync(file, { force: true });
