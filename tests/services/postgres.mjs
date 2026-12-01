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
const affected = (r) => [r.command, r.count, r.affectedRows, r.lastInsertRowid];
show('affected', [affected(await sql`insert into pk_items (name) values ('af1'), ('af2')`), affected(await sql`update pk_items set qty = 1 where name like 'af%'`),
    affected(await sql`select name from pk_items where name like 'af%'`), affected(await sql`delete from pk_items where name like 'af%'`),
    affected(await sql`create temp table pk_affected (x int)`)]);
try { await sql`insert into pk_items (id, name) values (1, 'again')`; } catch (e) { show('error members', [Object.keys(e), e.name, typeof e.line, e.constraint]); }
{
    const none = new SQL({ url: process.env.DATABASE_URL.replace(/:\d+\//, ':1/'), max: 2 });
    const r = await Promise.allSettled([none`select 1`, none`select 2`, none`select 3`]);
    show('refused', r.map((x) => [x.reason.name, x.reason.code, x.reason.message, Object.keys(x.reason)]));
    await none.close();
}
show('array values', await sql`select ${sql.array([1, 2])} a, ${sql.array(['a', 'b c', '', 'NULL', 'q"x', 'b\\s', '{x}', 'a,b', null])} b, ${sql.array([true, false])} c,
    ${sql.array([{ a: 1 }])} e, ${sql.array([[1, 2], [3, 4]])} g, ${sql.array([new Date(0)])} h, ${sql.array([])} i`.values());
show('array types', await sql`select ${sql.array([1, 2], 'INT8')} a, ${sql.array([1.5], 'FLOAT8')} b, ${sql.array(['a'], 'VARCHAR')} c, ${sql.array([true], 'BOOL')} d,
    ${sql.array([1], 'int')} e, ${sql.array(['2024-01-02'], 'DATE')} g, ${sql.array([1.5], 'FLOAT4')} i, ${sql.array([{ a: 1 }, { b: 'x y' }])}::jsonb[] j`.values());
show('array results', await sql`select '{1,2}'::int4[] a, '{1,2}'::int2[] b, '{1.5}'::float4[] c, '{1.5}'::float8[] d, '{1,NULL}'::int4[] e, '{{1,2},{3,4}}'::int4[] f,
    '{}'::int4[] g where ${1} = 1`.values());
show('array no param', await sql`select '{1,2}'::int4[] a, '{1.5}'::float4[] c`.values());
show('array any', await sql`select name from pk_items where qty = any(${sql.array([4, 6])}) order by 1`.values());
try { await sql`select ${sql.array([1], 'nope')} a`; } catch (e) { show('array bad type', e.message); }
const typeOf = async (v) => (await sql`select pg_typeof(${v}) a`.values())[0][0];
show('param types', [await typeOf(1), await typeOf(-1.5), await typeOf(2 ** 31), await typeOf(2 ** 53), await typeOf(NaN), await typeOf(true), await typeOf(10n),
    await typeOf(2n ** 70n), await typeOf(Buffer.from('x')), await typeOf(new Uint16Array(1))]);
show('param values', await sql`select ${1} a, ${'s'} b, ${true} c, ${2 ** 40} d, ${NaN} e, ${[1, 'a']} f, ${new Int16Array([1])} g, 'a' || ${1} h, ${1.5} + 1 i`.values());
try { await sql`select name from pk_items where name = ${5}`; } catch (e) { show('number as text', e.message); }
await sql`create temp table pk_json (j jsonb, k json)`;
show('json params', await sql`insert into pk_json values (${'{"a":1}'}, ${'plain'}), (${[1, 2]}, ${{ o: 1 }}), (${null}, ${new Date(0)}) returning *`.values());
try { await sql`insert into pk_json (j) values (${5})`; } catch (e) { show('json number', e.message); }
show('unsafe extra', await sql.unsafe('select $1::int as a', [1, 2]));
try { await sql.unsafe('select $1::int as a', [1, 'x']); } catch (e) { show('unsafe extra str', e.message); }
show('unsafe many', await sql.unsafe('select 1 as a; select 2 as b, 3 as c; create temp table pk_many (x int); insert into pk_many values (1), (2)'));
show('simple', await sql`select 1 as a; select '2024-01-02'::date as d`.simple());
show('simple values', await sql`select 1 as a; select 2 as b`.simple().values());
show('simple one', await sql`select 1 as a`.simple());
try { await sql`select ${1} as a`.simple(); } catch (e) { show('simple params', [e.name, e.code, e.message]); }
try { await sql`select 1 as a; select nope; select 3 as c`.simple(); } catch (e) { show('simple error', e.message); }
try { await sql`select 1 as a; select 2 as b`; } catch (e) { show('not simple', e.message); }
await Bun.write('/tmp/pk_services_many.sql', 'select 1 as a; select 2 as b');
show('file many', await sql.file('/tmp/pk_services_many.sql'));
{
    // A statement whose parameters the server infers is described first; the queries behind it wait, in order.
    const one = new SQL({ url: process.env.DATABASE_URL, max: 1 });
    const r = await Promise.allSettled([one`select ${'a'}::text as v`, one`select ${'b'}::text as v`, one`select ${1} as n`, one`selec ${'x'}::text`,
        one`selec ${'y'}::text`, one`select ${'c'}::text as v`, one`select ${'d'}::text || ${'e'} as w`, one.unsafe('select 1 as a; select 2 as b')]);
    show('described', r.map((x) => (x.status === 'fulfilled' ? (x.value.length === 1 ? x.value[0] : x.value.map((y) => y[0])) : x.reason.message)));
    const burst = await Promise.all(Array.from({ length: 300 }, (_, i) => one`select ${'s' + i}::text as s, ${i} as i`));
    show('described burst', [burst.every((x, i) => x[0].s === 's' + i && x[0].i === i), burst.length]);
    await one.close();
}
show('in objects', await sql`select name from pk_items where qty in ${sql([{ qty: 4 }, { qty: 6 }], 'qty')} order by 1`.values());
show('in objects 2', await sql`select name from pk_items where qty in ${sql([{ qty: 4 }, { qty: 6 }])} order by 1`.values());
show('in nothing', [(await sql`select name from pk_items where qty in ${sql([])}`).count, (await sql`select name from pk_items where qty not in ${sql([])}`).count]);
try { await sql`select name from pk_items where qty in ${sql([{ qty: 4, name: 'x' }], 'qty', 'name')}`; } catch (e) { show('in two columns', [e.name, e.message]); }
show('json helper', await sql`select ${sql.json({ a: [1] })}::jsonb as j`.values());
{
    const big = new SQL({ url: process.env.DATABASE_URL, bigint: true });
    show('bigint', [(await big`select 9007199254740993::int8 as b, '{1,2}'::int8[] as d, 1.5::numeric e, count(*) f, 1::int4 g from pk_items where ${1} = 1`)[0],
        (await big.unsafe('select 5::int8 as c'))[0]]);
    await big.close();
}
{
    const settled = (q) => q.then((v) => ['ok', v.length], (e) => [e.name, e.code, e.message]);
    const before = sql`select 2 as b`.cancel();
    show('cancel before', [before.cancelled, before.active, await settled(before)]);
    const running = sql`select pg_sleep(0.5) as s`;
    running.execute();
    await new Promise((r) => setTimeout(r, 100));
    const other = sql`select 7 as x`.values();
    const t = Date.now();
    running.cancel();
    show('cancel running', [await settled(running), Date.now() - t < 300, await other]);
    const done = sql`select 2 as b`;
    await done;
    show('cancel done', [done.cancel().cancelled, (await done)[0]]);
}
show('begin in begin', await sql.begin(async (tx) => { try { return await tx.begin(async () => 1); } catch (e) { return [e.name, e.code, e.message]; } }));
{
    const r = await sql.reserve();
    show('reserved begin', await r.begin(async (tx) => (await tx`select 1 as a`)[0]));
    r.release();
}
{
    const r = await sql`select name, qty, 1 as one from pk_items where qty = ${4}`;
    show('result class', [r.constructor.name, r instanceof Array, Array.isArray(r), JSON.stringify(r), r.map((x) => x.name).constructor.name, r.constructor[Symbol.species] === Array,
        Object.getOwnPropertyNames(r), Object.getOwnPropertySymbols(r).length, r.columns === r.columns, r.statement === r.statement]);
    show('result columns', r.columns.map((c) => [c.name, c.type, c.table > 0, c.number]));
    show('result statement', [r.statement.string, r.statement.types, Object.keys(r.statement), r.statement.columns === r.columns]);
    const typed = await sql`select ${1} a, ${'x'}::text b, ${true} c, ${1.5} d`;
    show('result types', [typed.columns, typed.statement]);
    const none = await sql`insert into pk_items (name) values (${'rc'})`;
    show('result no rows', [none.columns, none.statement, none.constructor.name]);
    const many = await sql.unsafe('select 1 as a; select 2 as b');
    show('result many', [many.constructor.name, many[0].constructor.name, many.columns, many[1].columns, many[1].statement]);
    show('result values', (await sql`select name from pk_items where qty = ${4}`.values()).columns.map((c) => c.name));
    const made = new r.constructor(3);
    show('result made', [made.length, made.count, made.command, Object.keys(made), made.columns]);
    const q = sql`select 1 as a`;
    show('query members', [Object.keys(q), Object.getOwnPropertyNames(q), JSON.stringify(q), q instanceof Promise, q.constructor.name]);
    await q;
}
try { await sql`select pg_typeof(${null}) a, ${undefined} b`; } catch (e) { show('null type', e.message); }
show('null values', await sql`select ${null}::text a, coalesce(${null}, 5) b, coalesce(${undefined}, 'x') c`.values());
for (const [text, params] of [['select $1::int as a, $2::int as b', [1]], ['select $1::text as a, $2::text as b', ['x']], ['select $1::int as a', []]])
    try { await sql.unsafe(text, params); } catch (e) { show('too few', [e.code, e.message]); }
show('after too few', await sql`select 1 as ok`.values());
{
    // Helpers where Bun allows none, and values that are no helper.
    const fails = async (label, f) => { try { show(label, await f()); } catch (e) { show(label, [e.name, e.code, e.message]); } };
    await fails('helper in where', () => sql`select name from pk_items where ${sql({ name: 'a' })}`);
    await fails('helper in select', () => sql`select ${sql(['name', 'qty'])} from pk_items`);
    await fails('helper list', () => sql`select ${sql([1, 2])}`);
    await fails('helper null', () => sql`select ${sql(null)} as x`);
    await fails('helper number', () => sql`select ${sql(5)} as x`);
    await fails('helper nothing', () => sql`select ${sql()} as x`);
    await fails('helper no columns', () => sql`insert into pk_items (name, qty) values ${sql(['z', 9])}`);
    await fails('helper alone', () => sql('name'));
    await fails('number alone', () => sql(5));
    await fails('helper upsert', () => sql`insert into pk_items ${sql({ id: 1, name: 'x' })} on conflict (id) do update set ${sql({ name: 'upserted' })} returning name`.values());
    await fails('helper IN', () => sql`UPDATE pk_items SET ${sql({ qty: 6 })} WHERE id IN
        ${sql([1])} RETURNING qty`.values());
    show('helper objects', [sql({ a: 1, b: 2 }, 'a'), sql([1, 2]), sql(null), sql('name').constructor.name]);
    await fails('begin nothing', () => sql.begin());
    await fails('begin no function', () => sql.begin('read only'));
    await fails('begin number', () => sql.begin(5, async () => 1));
    await fails('begin not function', () => sql.begin('read only', 5));
    await fails('begin on pool', () => sql`begin`);
    await fails('begin unsafe', () => sql.unsafe('  Begin; commit'));
    await fails('start on pool', () => sql`start transaction`.simple());
    await fails('commit on pool', async () => (await sql`commit`).command);
    await fails('begin text', () => sql`select 'begin' as x`.values());
    const one = new SQL({ url: process.env.DATABASE_URL, max: 1 });
    await fails('begin one', async () => [(await one`begin`).command, (await one`commit`).command]);
    await one.close();
    const r = await sql.reserve();
    await fails('begin reserved', async () => [(await r`begin`).command, (await r`commit`).command]);
    r.release();
}
{
    const fails = async (label, f) => { try { show(label, await f()); } catch (e) { show(label, [e.name, e.code, e.message, Object.keys(e)]); } };
    const members = (o) => Object.entries(o).map(([k, v]) => k + '=' + (k === 'password' ? '*' : k === 'port' || k === 'hostname' ? '.' : typeof v === 'function' ? 'fn' : Bun.inspect(v)));
    const url = process.env.DATABASE_URL;
    show('options', members(sql.options));
    show('options given', members(new SQL(url, { max: 3, idleTimeout: 5, maxLifetime: 60, connectionTimeout: 7, prepare: false, bigint: true, onconnect() {}, onclose() {} }).options));
    show('options names', Object.entries(new SQL({ host: 'h', port: 1, user: 'u', pass: 'p', db: 'd', idle_timeout: 2, max_lifetime: 3, connection_timeout: 4, ssl: true }).options)
        .map(([k, v]) => k + '=' + (k === 'tls' ? Object.keys(v) + ':' + v.serverName : v)));
    show('options url', Object.entries(new SQL('postgres://u:p@h:5/d?sslmode=require&application_name=x').options).map(([k, v]) => k + '=' + (k === 'tls' ? typeof v : k === 'query' ? v.split('\0') : v)));
    await fails('options max', () => new SQL(url, { max: 0 }));
    await fails('options idle', () => new SQL(url, { idleTimeout: -1 }));
    await fails('options adapter', () => new SQL(url, { adapter: 'nope' }));
    show('SQL members', [SQL.length, Object.getOwnPropertyNames(SQL).sort(), SQL.camel, SQL.pascal, SQL.kebab, SQL.camel.column.from === SQL.toCamel]);
    show('transforms', [SQL.toCamel('user_name_x'), SQL.fromCamel('userNameX'), SQL.toPascal('user_name'), SQL.fromPascal('UserName'), SQL.toKebab('user_name'), SQL.fromKebab('user-name')]);
    const camel = new SQL(url, { transform: SQL.camel, max: 1 });
    show('transform', [(await camel`select 1 as user_name, 2 as plain`)[0], (await camel.unsafe('select 1 as user_name'))[0]]);
    await camel.close();
    const fn = new SQL(url, { transform: { column: SQL.toPascal }, max: 1 });
    show('transform function', (await fn`select 1 as user_name`)[0]);
    await fn.close();
    const noPrepare = new SQL(url, { prepare: false, max: 1 });
    await noPrepare`select ${1} as a`;
    show('prepare false', [(await noPrepare`select count(*)::int n from pg_prepared_statements`)[0].n, (await noPrepare`select ${'x'}::text as a, ${1} b`)[0]]);
    await noPrepare.close();
    const events = [];
    const hooks = new SQL(url, { max: 1, onconnect: (e) => events.push(['connect', e]), onclose: (e) => events.push(['close', e && e.code]) });
    await hooks`select 1`;
    await hooks.close();
    await new Promise((r) => setTimeout(r, 100));
    show('hooks', events);
    const pid = async (s) => (await s`select pg_backend_pid() p`)[0].p;
    const idle = new SQL(url, { idleTimeout: 1, max: 1 });
    const lifetime = new SQL(url, { maxLifetime: 1, max: 1 });
    const pids = [await pid(idle), await pid(lifetime)];
    await new Promise((r) => setTimeout(r, 1500));
    show('idle and lifetime', [pids[0] !== await pid(idle), pids[1] !== await pid(lifetime)]);
    await idle.close();
    await lifetime.close();

    // What a transaction and a reservation have.
    show('members', [Object.keys(sql).sort().join(), await sql.begin(async (tx) => Object.keys(tx).sort().join())]);
    await fails('tx reserve', () => sql.begin(async (tx) => { const r = await tx.reserve(); const out = [typeof r.release, (await r`select 1 as a`)[0]]; r.release(); return out; }));
    await fails('tx close', () => sql.begin(async (tx) => { await tx.close(); }));
    await fails('after tx close', () => sql`select 1 as a`.values());
    await fails('connect', async () => [(await sql.connect()) === sql, await sql.begin(async (tx) => (await tx.connect()) === tx)]);
    await fails('reserved', async () => {
        const r = await sql.reserve();
        const out = [Object.keys(r).sort().join(), (await r.connect()) === r, typeof r[Symbol.dispose], typeof r[Symbol.asyncDispose], typeof sql[Symbol.asyncDispose], await r.release(), await r.release()];
        out.push(await r`select 1 as a`.then((v) => v[0], (e) => [e.code, e.message]));
        return out;
    });
    await fails('reserved close', async () => { const r = await sql.reserve(); return [await r.close(), await r`select 1 as a`.then((v) => v[0], (e) => [e.code, e.message])]; });
    await fails('distributed', () => sql.beginDistributed('pk_dtx1', async (tx) => { await tx`select 1`; return 5; }));
    await fails('distributed commit', () => sql.commitDistributed('pk_dtx1'));
    await fails('distributed rollback', () => sql.rollbackDistributed("pk'dtx"));
    await fails('distributed throws', () => sql.beginDistributed('pk_dtx3', async () => { throw new Error('dt'); }));
    await fails('distributed no fn', () => sql.beginDistributed('x'));
    show('distributed names', [sql.distributed === sql.beginDistributed, sql.transaction === sql.begin]);

    const got = [];
    const first = await sql.listen('pk_ch', (p, ...rest) => got.push([p, rest]));
    const second = await sql.listen('pk_ch', (p) => got.push(['second', p]));
    const other = await sql.listen('Pk Other', (p) => got.push(['other', p]), () => got.push('onlisten'));
    show('listen', [Object.getOwnPropertyNames(first), first.channel, typeof first.unlisten, first.constructor.name, first === second, other.channel]);
    show('notify', await sql.notify('pk_ch', 'one'));
    await sql.notify('Pk Other', 'two');
    await sql`select pg_notify('pk_ch', 'three')`;
    await sql.notify('pk_ch');
    await new Promise((r) => setTimeout(r, 200));
    show('notified', got);
    got.length = 0;
    show('unlisten', await first.unlisten());
    await sql.notify('pk_ch', 'after');
    await new Promise((r) => setTimeout(r, 200));
    show('after unlisten', got);
    await second.unlisten();
    await other.unlisten();
    await fails('notify object', () => sql.notify('pk_ch', { a: 1 }));
    await fails('listen nothing', () => sql.listen());
    await fails('listen no function', () => sql.listen('x'));
}
{
    const q = sql`select 1 as a`;
    const made = Bun.inspect(q);
    await q;
    const cancelled = sql`select 2 as b`.cancel();
    cancelled.catch(() => {});
    show('inspect query', [made, Bun.inspect(q), Bun.inspect(cancelled), Bun.inspect(sql('name'))]);
    try { await sql`selec 1`; } catch (e) { show('inspect error', Bun.inspect(e).split('\n').filter((l) => !/^\s+at /.test(l) && !/^\s*\d+ \|/.test(l) && !/^\s+\^/.test(l))); }
}
await sql`drop table pk_items`;
await sql.close();
show('closed', 'ok');

{
    // A burst on a new pool: the queries go to connections that still start.
    const pool = new SQL({ url: process.env.DATABASE_URL, max: 3 });
    const rows = await Promise.all(Array.from({ length: 500 }, (_, i) => pool`select ${i}::int as i, 'x' as s`));
    show('burst', [rows.length, rows.reduce((a, r) => a + r[0].i, 0), rows.every((r) => r.count === 1 && r.command === 'SELECT' && r[0].s === 'x'),
        Object.keys(rows[7])]);
    await pool.close();
}
{
    // The queries of the first turn keep their order on a connection that still starts.
    const one = new SQL({ url: process.env.DATABASE_URL, max: 1 });
    const r = await Promise.allSettled([one`create temp table pk_order (x int)`, one`insert into pk_order values (${1})`,
        one`insert into pk_order values (${2})`, one`select x from pk_order order by x`]);
    show('first turn', r.map((x) => (x.status === 'fulfilled' ? [x.value.command, x.value.count, [...x.value]] : x.reason.message)));
    await one.close();
}
{
    // One connection, one turn: plain results, a date, an error between them, values, two columns of one name.
    const one = new SQL({ url: process.env.DATABASE_URL, max: 1 });
    await one`select 1`;
    const mixed = await Promise.allSettled([
        one`select ${1}::int as a`, one`select ${2}::int as a`, one`select '2024-01-02'::date as d`, one`select ${3}::int as a`,
        one`select * from pk_no_such_table`, one`select ${4}::int as a`, one`select ${5}::int as a`.values(), one`select ${6}::int as a`,
        one`select 1 as a, 2 as a`, one`select 1 as a, 2 as a`, one`select g from generate_series(1, 3) g`, one`select ${7}::int as a where false`,
    ]);
    show('mixed', mixed.map((r) => (r.status === 'fulfilled' ? [r.value, r.value.count, r.value.command] : r.reason.code)));
    const q = one`select ${8}::int as a`;
    const before = q.active;
    const p = q.execute();
    show('active', [before, q.active, await p, q.active]);
    show('late values', await one`select ${9}::int as a`.execute().values());
    show('after late', await Promise.all([one`select ${10}::int as a`, one`select ${11}::int as a`]));
    await one.close();
}
{
    // No connection starts: each query of the burst fails.
    const bad = new SQL({ url: process.env.DATABASE_URL.replace(/:[^:@/]+@/, ':wrong@'), max: 3 });
    const r = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => bad`select ${i}::int as i`));
    show('wrong password', [r.filter((x) => x.status === 'rejected').length, [...new Set(r.map((x) => x.reason && x.reason.code))]]);
    await bad.close();
}
