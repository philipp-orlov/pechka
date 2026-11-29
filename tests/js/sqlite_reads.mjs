// bun:sqlite reads that follow each other in one turn share a read snapshot in pechka: what each sees must be what
// it would see alone. The expected output is Bun's.
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-reads-'));
const file = path.join(dir, 'a.db');
const a = new Database(file);
a.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, n REAL)');
const count = a.query('SELECT COUNT(*) AS c FROM t'), byId = a.query('SELECT name, n FROM t WHERE id = ?');
const insert = a.prepare('INSERT INTO t (id, name, n) VALUES (?, ?, ?)');
const out = [];

// A read, a write on the same handle, a read: the second read sees the write.
out.push(count.get().c, insert.run(1, 'one', 1.5).changes, count.get().c, byId.get(1).name);
// The same through another handle on the file, with reads on the first one before and after.
const b = new Database(file);
out.push(count.get().c, b.run('INSERT INTO t VALUES (2, ?, ?)', ['two', 2.5]).changes, count.get().c, byId.get(2).name);
// Inside a transaction of the first handle: its own writes are seen at once; the other handle sees them after COMMIT.
const countB = b.query('SELECT COUNT(*) AS c FROM t');
a.transaction(() => { insert.run(3, 'three', 3.5); out.push(count.get().c, byId.get(3).n, countB.get().c); })();
out.push(countB.get().c);
// A rolled back transaction leaves the reads as before.
try { a.transaction(() => { insert.run(4, 'four', 4.5); out.push(count.get().c); throw new Error('undo'); })(); } catch (e) { out.push(e.message); }
out.push(count.get().c, byId.get(4));
// All the binding forms, with reads between writes.
out.push(byId.get(1).n, byId.all(2).length, byId.values(3)[0].join(), a.query('SELECT id FROM t WHERE id > ? AND id < ? ORDER BY id').all(0, 3).map((r) => r.id).join());
out.push(a.query('SELECT id FROM t WHERE id IN (?, ?, ?, ?, ?) ORDER BY id').all(1, 2, 3, 4, 5).length, a.query('SELECT ? AS x, ? AS y').get(undefined, 'y').x);
out.push(a.query('SELECT $a AS a, $b AS b').get({ $a: 1, $b: 'b' }).b, a.query('SELECT ? AS a').get([7]).a, a.query('SELECT ?1 AS n, ?2 AS t').get(null, 'text').n);
out.push(insert.run(5, null, undefined).lastInsertRowid, byId.get(5).name, a.query('SELECT name FROM t WHERE id = ?').get(99));
// A statement that writes and returns rows; reads after an await and in a timer.
out.push(a.query('INSERT INTO t VALUES (6, ?, ?) RETURNING id').get('six', 6).id, count.get().c);
await null;
out.push(count.get().c);
b.run('DELETE FROM t WHERE id = 6');
await new Promise((ok) => setTimeout(ok, 5));
out.push(count.get().c, b.query('SELECT COUNT(*) AS c FROM t').get().c);
// Text of every kind, short and long, read back.
insert.run(7, 'héllo 世界', 0); insert.run(8, 'x'.repeat(100), 0); insert.run(9, '', 0);
out.push(byId.get(7).name, byId.get(8).name.length, JSON.stringify(byId.get(9).name), a.query('SELECT name FROM t ORDER BY id').values().length);
a.close(); b.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(out.map((v) => (v === undefined ? 'undefined' : JSON.stringify(v))).join(' '));
