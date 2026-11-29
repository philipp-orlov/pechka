// Bun.sql and SQL against PostgreSQL (tests/services/run.sh starts one): queries, parameters, types, helpers,
// transactions, reserved connections and errors, as Bun gives them.
import { SQL } from 'bun';

const show = (label, v) => console.log(label.padEnd(16), Bun.inspect(v).replace(/\s+/g, ' '));
const sql = new SQL(process.env.DATABASE_URL);

await sql`drop table if exists pk_items`;
const created = await sql`create table pk_items (id serial primary key, name text not null, qty int, price numeric(10,2),
    big bigint, ok boolean, data jsonb, at timestamptz, day date, tags text[], nums int[], blob bytea, f float8, u uuid)`;
show('create', [created.command, created.count]);
const ins = await sql`insert into pk_items (name, qty, price, big, ok, data, at, day, tags, nums, blob, f, u)
    values (${'apple'}, ${3}, ${'1.50'}, ${9007199254740993n}, ${true}, ${{ a: [1, 2], b: 'x' }}, ${new Date('2024-01-02T03:04:05.678Z')},
    ${'2024-05-06'}, ${sql.array(['a', 'b'])}, ${sql.array([1, 2, 3], 'int4')}, ${Buffer.from('hi')}, ${2.5}, ${'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'}) returning id`;
show('insert', [ins.command, ins.count, ins[0]]);
const rows = await sql`select * from pk_items`;
show('row', rows[0]);
show('types', Object.entries(rows[0]).map(([k, v]) => k + ':' + (v === null ? 'null' : v instanceof Date ? 'Date' : Buffer.isBuffer(v) ? 'Buffer' : Array.isArray(v) ? 'Array' : typeof v)));
show('count', [rows.count, rows.command, rows.length]);

await sql`insert into pk_items ${sql({ name: 'pear', qty: 5 })}`;
await sql`insert into pk_items ${sql([{ name: 'plum', qty: 7 }, { name: 'fig', qty: null }])}`;
await sql`insert into pk_items ${sql({ name: 'kiwi', qty: 1, extra: 'ignored' }, 'name', 'qty')}`;
const names = await sql`select name, qty from pk_items order by id`;
show('helpers', names);
show('in list', await sql`select name from pk_items where qty in ${sql([5, 7])} order by name`);
show('identifier', await sql`select count(*)::int as n from ${sql('pk_items')}`);
show('values', await sql`select name, qty from pk_items where qty = ${5}`.values());
show('raw', await sql`select name from pk_items where qty = ${5}`.raw());
show('unsafe', await sql.unsafe('select $1::int + 1 as x', [41]));
show('null param', await sql`select ${null}::text as v`);
show('update', (await sql`update pk_items set qty = qty + 1 where qty is not null`).count);
show('delete', (await sql`delete from pk_items where name = ${'fig'}`).count);

const r = await sql.begin(async (tx) => {
    await tx`insert into pk_items (name) values (${'tx1'})`;
    return (await tx`select count(*)::int as n from pk_items`)[0].n;
});
show('begin', r);
try {
    await sql.begin(async (tx) => {
        await tx`insert into pk_items (name) values (${'tx2'})`;
        throw new Error('rollback please');
    });
} catch (e) { show('rolled back', e.message); }
show('after rollback', (await sql`select count(*)::int as n from pk_items where name = 'tx2'`)[0].n);
await sql.begin(async (tx) => {
    await tx`insert into pk_items (name) values ('sp1')`;
    try {
        await tx.savepoint(async (sp) => { await sp`insert into pk_items (name) values ('sp2')`; throw new Error('inner'); });
    } catch (e) { show('savepoint', e.message); }
});
show('savepoints', await sql`select name from pk_items where name like 'sp%' order by name`.values());

const reserved = await sql.reserve();
show('reserved', (await reserved`select 1 as one`)[0]);
reserved.release();

try { await sql`selec 1`; } catch (e) { show('syntax', [e.name, e.code, e.errno, e.severity, e.message, e instanceof SQL.PostgresError, e instanceof SQL.SQLError]); }
try { await sql`insert into pk_items (name) values (${null})`; } catch (e) { show('not null', [e.code, e.errno, e.table, e.column, e.message]); }
try { await sql`select * from nope`; } catch (e) { show('no table', [e.errno, e.message]); }

const many = await Promise.all(Array.from({ length: 50 }, (_, i) => sql`select ${i}::int as i`));
show('parallel', many.every((rs, i) => rs[0].i === i));
show('default sql', typeof Bun.sql, Bun.sql === Bun.sql);
await sql`drop table pk_items`;
await sql.close();
show('closed', 'ok');
