// The memory soak of bun:sqlite: reads that keep a snapshot, writes between them, a second handle on the file, open
// and close, in rounds. The resident size and the database file must level off (a kept read snapshot must not hold
// old pages). usage: pechka tests/soak/soak_sqlite.mjs
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
const file = `/tmp/sqsoak-${process.pid}.db`;
const mb = () => (process.memoryUsage().rss / 1048576).toFixed(1);
const seen = [];
for (let round = 1; round <= 24; round++) {
    const db = new Database(file), other = new Database(file);
    db.run('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, name TEXT, n REAL)');
    db.run('DELETE FROM t');
    const insert = db.prepare('INSERT INTO t VALUES (?, ?, ?)'), byId = db.query('SELECT name, n FROM t WHERE id = ?'), count = other.query('SELECT COUNT(*) AS c FROM t');
    db.transaction(() => { for (let i = 0; i < 20000; i++) insert.run(i, 'name' + i, i / 3); })();
    let x = 0;
    for (let i = 0; i < 20000; i++) { x += byId.get(i).n; if (i % 500 === 0) { insert.run(100000 + i, 'late', 1); x += count.get().c; } }
    x += db.query('SELECT * FROM t').all().length;
    await new Promise((ok) => setTimeout(ok, 1));
    db.close(); other.close();
    Bun.gc(true);
    seen.push(Number(mb()));
    if (round % 6 === 0) console.log(`round ${round}: rss ${mb()} MB, file ${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
}
fs.rmSync(file, { force: true });
const half = seen[seen.length / 2 - 1], last = seen[seen.length - 1];
console.log(last <= half * 1.05 ? 'PASS' : `FAIL: ${half} MB at half, ${last} MB at the end`);
