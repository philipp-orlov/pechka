// The SQLite adapter of Bun.SQL: a database in memory or in a file, through the same tagged templates.
import { SQL } from 'bun';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const t = async (label, f) => {
    try { console.log(label, '=>', JSON.stringify(await f())); } catch (e) { console.log(label, 'THROW', e.constructor.name, e.code, e.errno, e.message); }
};
const show = (r) => [[...r], r.count, r.command, r.lastInsertRowid, r.affectedRows];

// (No name here is a file that can be made: Bun makes the file at once.)
for (const args of [[':memory:'], ['sqlite://:memory:'], ['sqlite://none/rel.db'], ['sqlite:none/rel.db'], ['sqlite:///abs/x.db'], ['file:none/rel.db'], ['file:///abs/y.db'],
    [{ adapter: 'sqlite' }], [{ adapter: 'sqlite', filename: 'none/f.db' }], ['sqlite://none/q.db?mode=ro'], [new URL('sqlite://none/u.db')], ['sqlite://'],
    [{ adapter: 'sqlite', filename: ':memory:', readonly: true, create: false, safeIntegers: true, strict: true }]]) {
    console.log(JSON.stringify(args), '->', JSON.stringify(new SQL(...args).options));
}

const sql = new SQL(':memory:');
console.log(Object.keys(sql).sort().join());
await t('create', async () => show(await sql`create table t (id integer primary key, name text unique not null, n real)`));
await t('insert', async () => show(await sql`insert into t (name, n) values (${'a'}, ${1.5})`));
await t('insert rows', async () => show(await sql`insert into t ${sql([{ name: 'b', n: 2 }, { name: 'c', n: 3 }])} returning *`));
await t('select in', async () => show(await sql`select * from t where name in ${sql(['a', 'c'])} order by id`));
await t('values', async () => show(await sql`select id, name from t order by id`.values()));
await t('raw', async () => (await sql`select 1 as i, 1.5 as f, 'ab' as s, null as n, x'0102' as b`.raw())[0].map((v) => v && [...v]));
await t('update', async () => show(await sql`update t set ${sql({ name: 'z', n: 9 })} where id = ${1}`));
await t('update none', async () => show(await sql`update t set n = 0 where id > 100`));
await t('delete', async () => show(await sql`delete from t where id = ${3}`));
await t('unsafe ?', async () => show(await sql.unsafe('select name from t where id = ?', [1])));
await t('unsafe $1', async () => show(await sql.unsafe('select name from t where id = $1', [1])));
await t('name', async () => show(await sql`select ${sql('name')} from ${sql('t')} order by id limit 1`));
await t('binds', async () => show(await sql`select ${1} as i, ${'x'} as s, ${null} as nul, ${undefined} as und, ${true} as bo, ${10n} as big, ${sql.json({ a: 1 })} as j`));
await t('bytes', async () => [...(await sql`select ${new Uint8Array([1, 2])} as u`)[0].u]);
await t('pragma', async () => show(await sql`pragma user_version`));
await t('with', async () => show(await sql`with x as (select 1 as a) select * from x`));
await t('a Date', () => sql`select ${new Date(0)} as d`);
await t('an object', () => sql`select ${{ a: 1 }} as d`);
await t('too many values', () => sql.unsafe('select ? as a', [1, 2]));
await t('too few values', () => sql.unsafe('select ? as a, ? as b', [1]));
await t('syntax', () => sql`selec 1`);
await t('no table', () => sql`select * from nope`);
await t('primary key', () => sql`insert into t (id, name) values (1, 'k')`);
await t('not null', () => sql`insert into t (name) values (${null})`);
await t('unique', () => sql`insert into t (name) values ('b')`);
await t('error class', async () => { try { await sql`selec`; } catch (e) { return [e instanceof SQL.SQLiteError, e instanceof SQL.SQLError, e.name, Object.keys(e)]; } });

await t('begin', () => sql.begin(async (tx) => { await tx`insert into t (name) values ('tx')`; return (await tx`select count(*) as c from t`)[0].c; }));
await t('begin, an error', () => sql.begin(async (tx) => { await tx`insert into t (name) values ('gone')`; throw new Error('undo'); }));
await t('count', async () => (await sql`select count(*) as c from t`)[0].c);
await t('savepoint', () => sql.begin(async (tx) => {
    await tx.savepoint(async (sp) => { await sp`insert into t (name) values ('sp')`; throw new Error('sp undo'); }).catch((e) => console.log('savepoint', e.message));
    await tx.savepoint('kept', (sp) => sp`insert into t (name) values ('sp2')`);
    return (await tx`select count(*) as c from t`)[0].c;
}));
await t('begin immediate', () => sql.begin('immediate', async () => 1));
await t('begin, a list', async () => (await sql.begin((tx) => [tx`select 1 as a`, tx`select 2 as b`])).map((r) => r[0]));
await t('begin()', () => sql.begin());
await t('begin nonsense', () => sql.begin('nonsense', async () => 1));
await t('tx members', () => sql.begin(async (tx) => typeof tx.savepoint + ' ' + Object.keys(tx).sort().join()));
await t('tx after its end', async () => { let keep; await sql.begin(async (tx) => { keep = tx; }); return keep`select 1`; });
await t('BEGIN and COMMIT', async () => [show(await sql`BEGIN`), show(await sql`COMMIT`)]);
await t('reserve', () => sql.reserve());
await t('listen', () => sql.listen('x', () => {}));
await t('notify', () => sql.notify('a', 'b'));
await t('beginDistributed', () => sql.beginDistributed('x', async () => {}));
await t('commitDistributed', () => sql.commitDistributed('a'));
await t('array', () => sql.array([1, 2]));
await t('connect', async () => (await sql.connect()) === sql);
const q = sql`select 1 as x`;
console.log(q, q.active, q.cancelled);
await q;
console.log(q);
await t('close', () => sql.close());
await t('after close', () => sql`select 1`);
await t('close again', () => sql.end());

// A file: what one SQL wrote, another reads.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sql-sqlite-'));
const one = new SQL('sqlite://' + path.join(dir, 'a.db'));
await one`create table kv (k text primary key, v text)`;
await one`insert into kv ${one({ k: 'x', v: 'y' })}`;
await one.close();
const two = new SQL({ adapter: 'sqlite', filename: path.join(dir, 'a.db') });
await t('file', async () => show(await two`select * from kv`));
await two.close();
await t('no folder', () => new SQL('sqlite://' + path.join(dir, 'none', 'b.db'))`select 1`);
fs.rmSync(dir, { recursive: true });
