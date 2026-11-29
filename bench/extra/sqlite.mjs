// bun:sqlite: 100,000 inserts in a transaction, a select of all rows, 50,000 point queries, a GROUP BY.
// usage: pechka bench/extra/sqlite.mjs   (prints each part's time, best of 3 on a new in-memory database)
import { Database } from 'bun:sqlite';
const best = {};
for (let run = 0; run < 3; run++) {
    const db = new Database(':memory:');
    db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL, grp INTEGER)');
    const part = (name, f) => { const a = performance.now(); const r = f(); const ms = performance.now() - a; best[name] = Math.min(best[name] ?? 1e9, ms); return r; };
    const insert = db.prepare('INSERT INTO t (id, name, score, grp) VALUES (?, ?, ?, ?)');
    part('insert 100,000', () => db.transaction(() => { for (let i = 0; i < 100000; i++) insert.run(i, 'name' + i, i * 0.5, i % 100); })());
    const n = part('select all', () => db.query('SELECT * FROM t').all().length);
    const byId = db.query('SELECT name, score FROM t WHERE id = ?');
    const s = part('50,000 point queries', () => { let x = 0; for (let i = 0; i < 50000; i++) x += byId.get((i * 7919) % 100000).score; return x; });
    const g = part('group by', () => db.query('SELECT grp, COUNT(*) AS c, SUM(score) AS s FROM t GROUP BY grp').all().length);
    if (run === 0) console.log(n, s, g);
    db.close();
}
for (const [k, v] of Object.entries(best)) console.log(k.padEnd(24), v.toFixed(1), 'ms');
