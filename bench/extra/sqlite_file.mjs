// bun:sqlite on a database file: commits that reach the disk, and the reads that follow.
// usage: pechka bench/extra/sqlite_file.mjs DIR [default|wal|wal-normal]   (prints each part's time, best of 3 on a new file)
// default: the settings of a new database. wal: PRAGMA journal_mode = WAL. wal-normal: also PRAGMA synchronous = NORMAL,
// where SQLite does not flush at a commit.
import { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
const dir = process.argv[2] ?? '.', mode = process.argv[3] ?? 'default';
const path = dir + '/bench-sqlite-file.db';
const best = {};
for (let run = 0; run < 3; run++) {
    for (const suffix of ['', '-wal', '-shm', '-journal', '-lock']) rmSync(path + suffix, { force: true });
    const db = new Database(path);
    if (mode !== 'default') db.run('PRAGMA journal_mode = WAL');
    if (mode === 'wal-normal') db.run('PRAGMA synchronous = NORMAL');
    db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL, grp INTEGER)');
    const part = (name, f) => { const a = performance.now(); const r = f(); const ms = performance.now() - a; best[name] = Math.min(best[name] ?? 1e9, ms); return r; };
    const insert = db.prepare('INSERT INTO t (id, name, score, grp) VALUES (?, ?, ?, ?)');
    part('insert 100,000 in one transaction', () => db.transaction(() => { for (let i = 0; i < 100000; i++) insert.run(i, 'name' + i, i * 0.5, i % 100); })());
    part('1,000 inserts, a commit each', () => { for (let i = 0; i < 1000; i++) insert.run(100000 + i, 'name' + i, i * 0.5, i % 100); });
    const update = db.prepare('UPDATE t SET score = score + 1 WHERE id = ?');
    part('1,000 updates, a commit each', () => { for (let i = 0; i < 1000; i++) update.run((i * 7919) % 100000); });
    const n = part('select all', () => db.query('SELECT * FROM t').all().length);
    const byId = db.query('SELECT name, score FROM t WHERE id = ?');
    const s = part('50,000 point queries', () => { let x = 0; for (let i = 0; i < 50000; i++) x += byId.get((i * 7919) % 100000).score; return x; });
    const g = part('group by', () => db.query('SELECT grp, COUNT(*) AS c, SUM(score) AS s FROM t GROUP BY grp').all().length);
    if (run === 0) console.log(mode, n, s, g);
    db.close();
}
for (const suffix of ['', '-wal', '-shm', '-journal', '-lock']) rmSync(path + suffix, { force: true });
for (const [k, v] of Object.entries(best)) console.log(k.padEnd(36), v.toFixed(1), 'ms');
