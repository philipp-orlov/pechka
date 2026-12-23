// bun:sqlite's SQL functions, aggregates and update hooks (Bun 1.5). The expected results are those that Bun's tests state.
import { Database } from 'bun:sqlite';
let n = 0, wrong = 0;
const show = (v) => Bun.inspect(v);
const same = (name, got, want) => { n++; if (show(got) !== show(want)) { wrong++; console.log('WRONG', name, '\n  got ', show(got), '\n  want', show(want)); } };
const error = (fn) => { try { fn(); return 'no error'; } catch (e) { return e; } };
const fails = (name, fn, type, message) => { const e = error(fn); same(name, [e?.name, e?.message], [type, message]); };
const busy = 'This database connection is busy executing a query';
const numbers = () => { const db = new Database(); db.run("CREATE TABLE t (k, a)"); db.run("INSERT INTO t VALUES ('x', 1), ('x', 2), ('y', 3), ('y', 4), ('y', 5)"); return db; };

// ---- results and arguments ----
for (const [value, type, back] of [[1, 'integer', 1], [2 ** 40, 'integer', 2 ** 40], [1.5, 'real', 1.5], [2 ** 60, 'real', 2 ** 60], [-0, 'real', -0], [Infinity, 'real', Infinity],
    [NaN, 'null', null], ['text', 'text', 'text'], ['', 'text', ''], ['é😀', 'text', 'é😀'], ['a\0b', 'text', 'a\0b'], [null, 'null', null], [undefined, 'null', null],
    [true, 'integer', 1], [false, 'integer', 0], [2n ** 62n, 'integer', 2 ** 62], [new Uint8Array([1, 2]), 'blob', new Uint8Array([1, 2])], [new Uint8Array(0), 'blob', new Uint8Array(0)],
    [Buffer.from('ab'), 'blob', new Uint8Array([97, 98])], [new Uint8Array([3, 4]).buffer, 'blob', new Uint8Array([3, 4])]]) {
    const db = new Database();
    db.function('f', () => value);
    same('result ' + show(value), db.query('SELECT typeof(f()) AS result, typeof(?1) AS bound, f() AS value').get(value), { result: type, bound: type, value: back });
}
for (const value of [{}, [1], new Date(0), Symbol('s'), () => 1, Promise.resolve(1)]) {
    const db = new Database();
    db.function('bad name', () => value);
    fails('not a result', () => db.query('SELECT "bad name"() AS a').get(), 'TypeError', 'User-defined function bad name() returned an invalid value');
    fails('not a result, run', () => db.run('SELECT "bad name"()'), 'TypeError', 'User-defined function bad name() returned an invalid value');
}
{
    const db = new Database(), calls = [];
    same('returns the database', db.function('one', () => 1) === db && db.function('two', {}, () => 2) === db && db.function('three', null, () => 3) === db, true);
    same('three', db.query('SELECT one() + two() + three() AS n').get(), { n: 6 });
    db.function('wraps', () => 2n ** 64n - 1n);
    same('wraps', db.query('SELECT wraps() AS result, ? AS bound').get(2n ** 64n - 1n), { result: -1, bound: -1 });
    db.function('big', { safeIntegers: true }, () => 2n ** 63n);
    fails('too big', () => db.query('SELECT big()').get(), 'RangeError', "BigInt value '9223372036854775808' is out of range");
    db.function('f', { varargs: true }, function (...args) { calls.push([this, ...args]); });
    db.run("SELECT f(1, 1.5, 'a', '', x'0102', x'', NULL, 9007199254740993)");
    same('arguments', calls, [[undefined, 1, 1.5, 'a', '', new Uint8Array([1, 2]), new Uint8Array(0), null, 9007199254740992]]);
}
for (const [all, own, type] of [[{}, {}, 'number'], [{}, { safeIntegers: true }, 'bigint'], [{ safeIntegers: true }, {}, 'bigint'], [{ safeIntegers: true }, { safeIntegers: false }, 'number']]) {
    const db = new Database(':memory:', all);
    db.function('f', own, (a) => typeof a);
    db.aggregate('g', { ...own, step: (_, a) => typeof a });
    same('integers', db.query('SELECT f(1) AS f, g(1) AS g').get(), { f: type, g: type });
}

// ---- which function ----
{
    const db = new Database();
    db.function('f', () => 'none');
    db.function('f', (a) => 'one');
    db.function('f', (a, b, c) => 'three');
    same('by count', db.query('SELECT f() AS a, f(1) AS b, f(1, 2, 3) AS c').get(), { a: 'none', b: 'one', c: 'three' });
    same('no such count', String(error(() => db.query('SELECT f(1, 2)').get()).message).includes('wrong number of arguments to function f()'), true);
    db.function('f', { varargs: true }, (...args) => 'any ' + args.length);
    same('any count', db.query('SELECT f(1) AS b, f(1, 2) AS d, f(1, 2, 3, 4) AS e').get(), { b: 'one', d: 'any 2', e: 'any 4' });
    db.function('g', (a, b = 1, ...rest) => 'g');
    same('length', db.query('SELECT g(1) AS g').get(), { g: 'g' });
    db.function('h', () => 'first');
    const query = db.query("SELECT h() AS f, upper('a') AS u");
    same('first', query.get(), { f: 'first', u: 'A' });
    db.function('H', () => 'second');
    db.function('upper', (a) => 'mine');
    same('second', query.get(), { f: 'second', u: 'mine' });
    db.aggregate('h', { start: 'third', step: () => {} });
    same('third', query.get(), { f: 'third', u: 'mine' });
    db.function('h', () => 'fourth');
    same('fourth', query.get(), { f: 'fourth', u: 'mine' });
}
{
    const db = new Database();
    db.run('CREATE TABLE t (a)');
    db.function('plain', (a) => a);
    db.function('pure', { deterministic: true }, (a) => a);
    same('plain index', error(() => db.run('CREATE INDEX i ON t (plain(a))')).name, 'SQLiteError');
    db.run('CREATE INDEX i ON t (pure(a))');
    db.run('INSERT INTO t VALUES (1)');
    same('index', db.query('SELECT a FROM t WHERE pure(a) = 1').all(), [{ a: 1 }]);
}
{
    const db = new Database();
    db.function('open', () => 1);
    db.function('direct', { directOnly: true }, () => 1);
    db.aggregate('directsum', { directOnly: true, start: 0, step: (sum, a) => sum + a });
    for (const sql of ['CREATE TABLE t (a)', 'CREATE TABLE log (a)', 'CREATE VIEW ok AS SELECT open() AS a', 'CREATE VIEW v AS SELECT direct() AS a', 'CREATE VIEW w AS SELECT directsum(1) AS a',
        'CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (direct()); END']) db.run(sql);
    same('direct', db.query('SELECT direct() AS a, directsum(2) AS b, (SELECT a FROM ok) AS c').get(), { a: 1, b: 2, c: 1 });
    fails('view', () => db.query('SELECT a FROM v').get(), 'SQLiteError', 'unsafe use of direct()');
    fails('aggregate in a view', () => db.query('SELECT a FROM w').get(), 'SQLiteError', 'unsafe use of directsum()');
    fails('trigger', () => db.run('INSERT INTO t VALUES (1)'), 'SQLiteError', 'unsafe use of direct()');
}

// ---- what a function throws ----
{
    const db = new Database();
    let value, fail = true;
    db.function('f', () => { if (fail) throw value; return 1; });
    const query = db.prepare('SELECT f() AS f');
    for (value of [new RangeError('mine'), 'a string', 0, null, undefined, { an: 'object' }])
        for (const [name, run] of Object.entries({ get: () => query.get(), all: () => query.all(), values: () => query.values(), run: () => query.run(), iterate: () => [...query.iterate()], db: () => db.run('SELECT f()') })) {
            let caught = 'nothing';
            try { run(); } catch (e) { caught = e; }
            same('thrown ' + name, caught === value, true);
        }
    fail = false;
    same('works again', query.get(), { f: 1 });
}
{
    const db = numbers(), seen = [];
    let failAt = 3;
    db.function('f', (a) => { seen.push(a); if (a === failAt) throw new Error('row ' + a); return a; });
    const query = db.query('SELECT f(a) AS a FROM t');
    fails('a later row', () => query.all(), 'Error', 'row 3');
    same('not called again', seen, [1, 2, 3]);
    failAt = 0;
    same('all rows', query.values(), [[1], [2], [3], [4], [5]]);
    db.run('CREATE TABLE u (a)');
    failAt = 2;
    const insert = db.prepare('INSERT INTO u VALUES (f(?))');
    fails('transaction', () => db.transaction(() => [1, 2, 3].forEach((a) => insert.run(a)))(), 'Error', 'row 2');
    same('rolled back', [db.inTransaction, db.query('SELECT count(*) AS n FROM u').get()], [false, { n: 0 }]);
}

// ---- while a function runs ----
const uses = {
    'running get': ({ running }) => running.get(), 'running run': ({ running }) => running.run(), 'running values': ({ running }) => running.values(),
    'running iterate': ({ running }) => running.iterate().next(), 'running finalize': ({ running }) => running.finalize(), 'running as': ({ running }) => running.as(class {}),
    'running columnNames': ({ running }) => running.columnNames, 'other get': ({ other }) => other.get(), 'other finalize': ({ other }) => other.finalize(),
    run: ({ db }) => db.run('SELECT 1'), prepare: ({ db }) => db.prepare('SELECT 1'), query: ({ db }) => db.query("SELECT 'new'"), close: ({ db }) => db.close(),
    function: ({ db }) => db.function('g', () => 1), aggregate: ({ db }) => db.aggregate('g', { step: () => 1 }), inTransaction: ({ db }) => db.inTransaction,
    transaction: ({ db }) => db.transaction(() => 1)(), onInsert: ({ db }) => db.onInsert, 'onInsert = null': ({ db }) => { db.onInsert = null; },
};
for (const [name, use] of Object.entries(uses)) {
    const db = new Database(), errors = [];
    db.run('CREATE TABLE t (a)');
    db.run('INSERT INTO t VALUES (1), (2), (3)');
    const other = db.prepare("SELECT 'other' AS a");
    const attempt = () => { const e = error(() => use({ db, running, other })); errors.push(e.name + ': ' + e.message); };
    db.function('f', (a) => (attempt(), a * 10));
    db.aggregate('g', { start: 0, step: (sum, a) => (attempt(), sum + a), result: (sum) => (attempt(), sum) });
    let running = db.prepare('SELECT f(a) AS a FROM t');
    same('busy, rows ' + name, running.all(), [{ a: 10 }, { a: 20 }, { a: 30 }]);
    running = db.prepare('SELECT g(a) AS a FROM t');
    same('busy, sum ' + name, running.get(), { a: 6 });
    same('busy ' + name, errors, Array(7).fill('TypeError: ' + busy));
    same('other ' + name, other.get(), { a: 'other' });
}
{
    const db = new Database(), second = new Database();
    second.function('twice', (a) => a * 2);
    db.function('f', (a) => second.query('SELECT twice(?) AS a').get(a).a);
    same('another connection', db.query('SELECT f(21) AS a').get(), { a: 42 });
    for (const method of ['next', 'return']) {
        const parked = db.prepare('SELECT 1 AS a UNION ALL SELECT 2 UNION ALL SELECT 3').iterate();
        parked.next();
        db.function('p', () => parked[method]());
        fails('iterator ' + method, () => db.run('SELECT p()'), 'TypeError', busy);
        same('it ended', parked.next(), { value: undefined, done: true });
    }
}

// ---- aggregates ----
for (const [options, all, none] of [[{ start: 100, step: (sum, a) => sum + a }, 115, 100], [{ step: (sum, a) => sum + a }, 15, null], [{ start: undefined, step: (sum, a) => sum + a }, 15, null],
    [{ start: () => 1000, step: (sum, a) => sum + a }, 1015, 1000], [{ start: 0, step: (sum, a) => sum + a, result: (sum) => 'sum ' + sum }, 'sum 15', 'sum 0'],
    [{ start: () => [], step: (list, a) => void list.push(a), result: (list) => list.join() }, '1,2,3,4,5', ''], [{ start: 1, step: (_, a) => null }, null, 1]]) {
    const db = numbers();
    db.aggregate('g', options);
    same('aggregate', [db.query('SELECT g(a) AS g FROM t').get(), db.query('SELECT g(a) AS g FROM t WHERE 0').get()], [{ g: all }, { g: none }]);
}
{
    const db = numbers(), receivers = new Set();
    let started = 0;
    db.aggregate('g', {
        start() { receivers.add(this); return [++started]; }, step(list, a) { receivers.add(this); list.push(a); },
        inverse(list) { receivers.add(this); list.splice(1, 1); }, result(list) { receivers.add(this); return list.join(); },
    });
    same('groups', db.query('SELECT k, g(a) AS g FROM t GROUP BY k ORDER BY k').values(), [['x', '1,1,2'], ['y', '2,3,4,5']]);
    same('window', db.query('SELECT g(a) OVER (ORDER BY a ROWS 1 PRECEDING) AS g FROM t').values(), [['3,1'], ['3,1,2'], ['3,2,3'], ['3,3,4'], ['3,4,5']]);
    same('this', [...receivers], [undefined]);
    db.aggregate('s', { start: 0, step: (sum, a) => sum + a, inverse: (sum, a) => sum - a, result: (sum) => sum * 10 });
    same('window sum', db.query('SELECT s(a) OVER (ORDER BY a ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING) AS g FROM t').values(), [[30], [60], [90], [120], [90]]);
    db.aggregate('p', { start: 0, step: (sum, a) => sum + a });
    fails('no window', () => db.query('SELECT p(a) OVER (ORDER BY a) FROM t').all(), 'SQLiteError', 'p() may not be used as a window function');
    db.aggregate('none', { start: 0, step: (count) => count + 1 });
    db.aggregate('two', { start: 0, step: (sum, a, b) => sum + a * b });
    db.aggregate('widest', { start: 0, step: (sum, a) => sum + a, inverse: (sum, a, b) => sum - a });
    db.aggregate('anything', { varargs: true, start: 0, step: (sum, ...args) => sum + args.length });
    same('counts', db.query('SELECT none() AS a, two(a, 2) AS c, widest(a, 0) AS d, anything() + anything(1, 2, 3) AS e FROM t').get(), { a: 5, c: 30, d: 15, e: 15 });
    db.aggregate('list', { start: () => [], step: (list, a) => void list.push(a) });
    fails('bad result', () => db.query('SELECT list(a) FROM t').get(), 'TypeError', 'User-defined function list() returned an invalid value');
}
for (const where of ['start', 'step', 'inverse', 'result']) {
    const db = numbers(), mine = new RangeError(where), calls = [];
    let fail = true;
    const callback = (name, value) => { calls.push(name); if (fail && name === where) throw mine; return value; };
    db.aggregate('g', { start: () => callback('start', 0), step: (sum, a) => callback('step', sum + a), inverse: (sum, a) => callback('inverse', sum - a), result: (sum) => callback('result', sum) });
    const query = db.prepare('SELECT g(a) OVER (ORDER BY a ROWS 1 PRECEDING) AS g FROM t');
    for (const run of [() => query.all(), () => query.run(), () => db.run(String(query))]) {
        calls.length = 0;
        same('thrown in ' + where, [error(run) === mine, calls.at(-1), calls.filter((c) => c === where).length], [true, where, 1]);
    }
    fail = false;
    same('after ' + where, query.values(), [[1], [3], [5], [7], [9]]);
}

// ---- arguments that are refused ----
const length = (value) => Object.defineProperty(() => {}, 'length', { value });
for (const [args, message] of [[[], 'Expected first argument to be a string'], [[1, () => {}], 'Expected first argument to be a string'], [['f'], 'Expected last argument to be a function'],
    [['f', {}], 'Expected last argument to be a function'], [['f', {}, 'fn'], 'Expected last argument to be a function'], [['f', 1, () => {}], 'Expected second argument to be an options object'],
    [['', () => {}], 'User-defined function name cannot be an empty string'], [['f', { varargs: 1 }, () => {}], 'Expected the "varargs" option to be a boolean'],
    [['f', { directOnly: null }, () => {}], 'Expected the "directOnly" option to be a boolean'], [['f', length(1.5)], 'Expected function.length to be a non-negative integer'],
    [['f', length(-1)], 'Expected function.length to be a non-negative integer']]) fails('function ' + show(args), () => new Database().function(...args), 'TypeError', message);
for (const [args, message] of [[[], 'Expected first argument to be a string'], [['g'], 'Expected second argument to be an options object'], [['g', null], 'Expected second argument to be an options object'],
    [['g', () => {}], 'Expected second argument to be an options object'], [['', { step: () => {} }], 'User-defined function name cannot be an empty string'], [['g', {}], 'Missing required option "step"'],
    [['g', { step: null }], 'Missing required option "step"'], [['g', { step: 1 }], 'Expected the "step" option to be a function'], [['g', { step: () => {}, inverse: 'no' }], 'Expected the "inverse" option to be a function'],
    [['g', { step: () => {}, result: {} }], 'Expected the "result" option to be a function'], [['g', { step: () => {}, safeIntegers: 1 }], 'Expected the "safeIntegers" option to be a boolean'],
    [['g', { step: length('1') }], 'Expected function.length to be a non-negative integer']]) fails('aggregate ' + show(args), () => new Database().aggregate(...args), 'TypeError', message);
{
    const db = new Database(), reads = [];
    db.aggregate('g', new Proxy({ start: 0, step: (sum, a) => sum + a }, { get: (target, key) => (reads.push(key), target[key]) }));
    same('reads', reads, ['start', 'step', 'inverse', 'result', 'safeIntegers', 'deterministic', 'directOnly', 'varargs']);
    for (const define of [() => db.function('é'.repeat(128), () => 1), () => db.aggregate('é'.repeat(128), { step: () => 1 }), () => db.function('f', length(100000))])
        same('misuse', [error(define).code, error(define).message], ['SQLITE_MISUSE', 'bad parameter or other API misuse']);
    db.function('é'.repeat(127), () => 1);
    same('null byte', error(() => db.function('a\0b', () => 1)).code, 'ERR_INVALID_ARG_VALUE');
    db.close();
    fails('closed', () => db.function('f', () => 1), 'Error', 'Database has closed');
}

// ---- hooks ----
const names = ['onInsert', 'onUpdate', 'onDelete'];
const table = (options) => { const db = new Database(':memory:', options); db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, a)'); return db; };
const record = (db) => { const calls = []; for (const name of names) db[name] = function (database, ...rest) { calls.push([name, this === db && database === db, ...rest]); }; return calls; };
{
    const db = table(), calls = record(db);
    for (const sql of ["INSERT INTO t VALUES (7, 'a'), (8, 'b')", "UPDATE t SET a = 'c' WHERE id = 8", 'UPDATE t SET id = 9 WHERE id = 8', 'DELETE FROM t WHERE id = 7', 'SELECT * FROM t']) db.run(sql);
    same('hooks', calls, [['onInsert', true, 't', 7, 'main'], ['onInsert', true, 't', 8, 'main'], ['onUpdate', true, 't', 8, 'main'], ['onUpdate', true, 't', 9, 'main'], ['onDelete', true, 't', 7, 'main']]);
}
for (const run of [(db, sql) => db.run(sql), (db, sql) => db.run('SELECT 1; ' + sql), (db, sql) => db.prepare(sql).run(), (db, sql) => db.prepare(sql + ' RETURNING id').get(), (db, sql) => db.query(sql + ' RETURNING id').all(),
    (db, sql) => db.query(sql + ' RETURNING id').values(), (db, sql) => [...db.query(sql + ' RETURNING id').iterate()], (db, sql) => db.transaction(() => db.run(sql))()]) {
    const db = table(), calls = record(db);
    run(db, "INSERT INTO t VALUES (1, 'a'), (2, 'b')");
    same('hook, ' + run, calls, [['onInsert', true, 't', 1, 'main'], ['onInsert', true, 't', 2, 'main']]);
}
{
    const db = table();
    db.run('CREATE TABLE log (a)');
    db.run('CREATE TABLE w (k PRIMARY KEY) WITHOUT ROWID');
    db.run('CREATE TEMP TABLE scratch (a)');
    db.run('CREATE TRIGGER tr AFTER DELETE ON t BEGIN INSERT INTO log VALUES (old.id); END');
    db.run("INSERT INTO t VALUES (5, 'a')");
    const calls = record(db);
    db.run('INSERT INTO scratch VALUES (1)');
    db.run('DELETE FROM t WHERE id = 5');
    db.run('INSERT INTO w VALUES (2)');
    same('trigger, temp', calls, [['onInsert', true, 'scratch', 1, 'temp'], ['onDelete', true, 't', 5, 'main'], ['onInsert', true, 'log', 1, 'main']]);
    calls.length = 0;
    fails('rolled back', () => db.transaction(() => { db.run("INSERT INTO t VALUES (1, 'a')"); throw new Error('rolled back'); })(), 'Error', 'rolled back');
    same('was reported', calls, [['onInsert', true, 't', 1, 'main']]);
    calls.length = 0;
    db.run("INSERT INTO t VALUES (1, 'a')");
    db.run("INSERT OR REPLACE INTO t VALUES (1, 'new')");
    same('replace', calls, [['onInsert', true, 't', 1, 'main'], ['onInsert', true, 't', 1, 'main']]);
    db.run('CREATE TABLE plain (a)');
    db.run('INSERT INTO plain VALUES (1), (2)');
    calls.length = 0;
    db.run('DELETE FROM plain');
    same('emptied', calls, []);
}
for (const [options, small, large] of [[{}, 1, 2 ** 53], [{ safeIntegers: true }, 1n, 2n ** 53n + 1n]]) {
    const db = table(options), rowids = [];
    db.onInsert = (_, __, rowid) => void rowids.push(rowid);
    db.run("INSERT INTO t VALUES (1, 'a'), (9007199254740993, 'b')");
    same('rowid', rowids, [small, large]);
}
{
    const db = table();
    same('none', [names.map((name) => db[name]), Object.keys(db).some((k) => names.includes(k))], [[null, null, null], false]);
    const calls = record(db), hooks = names.map((name) => db[name]);
    db.onInsert = null;
    db.onDelete = undefined;
    same('read back', names.map((name) => db[name] === hooks[names.indexOf(name)]), [false, true, false]);
    const all = () => { for (const sql of ["INSERT INTO t VALUES (1, 'a')", "UPDATE t SET a = 'b'", 'DELETE FROM t WHERE id = 1']) db.run(sql); };
    all();
    same('one left', calls, [['onUpdate', true, 't', 1, 'main']]);
    db.onUpdate = null;
    all();
    same('none left', calls.length, 1);
    for (const value of [1, 'f', {}, [], true, Symbol('s')]) {
        db.onInsert = hooks[0];
        fails('not a hook', () => { db.onInsert = value; }, 'TypeError', 'Expected a function or null');
        same('it stays', db.onInsert === hooks[0], true);
    }
}
for (const [name, use] of Object.entries(uses)) {
    const db = table(), other = db.prepare('SELECT count(*) AS n FROM t'), running = db.prepare('INSERT INTO t VALUES (?, ?)'), errors = [];
    db.onInsert = () => { const e = error(() => use({ db, running, other })); errors.push(e.name + ': ' + e.message); };
    same('busy hook ' + name, [running.run(1, 'a'), errors, other.get()], [{ changes: 1, lastInsertRowid: 1 }, ['TypeError: ' + busy], { n: 1 }]);
}
{
    const db = table(), second = table(), { promise, resolve } = Promise.withResolvers();
    db.onInsert = (_, name, rowid) => {
        second.run('INSERT INTO t VALUES (?, ?)', rowid, name);
        queueMicrotask(() => resolve(db.query('SELECT a FROM t WHERE id = ?').get(rowid)));
    };
    db.run("INSERT INTO t VALUES (3, 'mine')");
    same('second', second.query('SELECT * FROM t').all(), [{ id: 3, a: 't' }]);
    same('later', await promise, { a: 'mine' });
    db.close();
    same('closed', names.map((name) => db[name]), [null, null, null]);
    fails('closed, set', () => { db.onInsert = null; }, 'Error', 'Database has closed');
}
{
    const db = table(), log = [];
    db.onInsert = (_, __, rowid) => { log.push('hook ' + rowid); if (rowid !== 2) throw new RangeError('thrown for ' + rowid); };
    const listener = (e, origin) => log.push([e.name, e.message, origin, error(() => db.run('SELECT 1')).message].join(': '));
    process.on('uncaughtException', listener);
    log.push(db.run("INSERT INTO t VALUES (1, 1), (2, 2), (3, 3)"));
    process.off('uncaughtException', listener);
    same('a hook that throws', log, ['hook 1', 'RangeError: thrown for 1: uncaughtException: ' + busy, 'hook 2', 'hook 3', 'RangeError: thrown for 3: uncaughtException: ' + busy, { changes: 3, lastInsertRowid: 3 }]);
    const child = Bun.spawnSync([process.execPath, '-e', "const db = new (require('bun:sqlite').Database)(); db.run('CREATE TABLE t (id INTEGER PRIMARY KEY)'); db.onInsert = () => { throw new RangeError('from the hook'); };" +
        "process.on('exit', (code) => console.log('exit', code)); console.log(db.run('INSERT INTO t VALUES (1)').changes); setTimeout(() => console.log('not reached'), 0);"]);
    same('no listener', [child.stdout.toString(), child.exitCode, child.stderr.toString().includes('RangeError: from the hook')], ['1\nexit 1\n', 1, true]);
}

// ---- values that are bound ----
const kBinding = 'Binding expected string, TypedArray, boolean, number, bigint or null';
for (const make of [() => new Date(0), () => new Map([['a', 1]]), () => new Set([1]), () => Promise.resolve(1), () => /x/, () => new Error('e'), () => new String('x')]) {
    const db = new Database();
    db.run('CREATE TABLE t (a)');
    const insert = db.prepare('INSERT INTO t VALUES (?)');
    for (const call of [() => insert.run(make()), () => insert.get(make()), () => insert.all(make()), () => insert.values(make()), () => insert.run([make()]), () => db.run('INSERT INTO t VALUES (?)', make()), () => db.prepare('INSERT INTO t VALUES (?)', make())])
        fails('binding ' + show(make()), call, 'TypeError', kBinding);
    same('nothing written', db.query('SELECT count(*) AS n FROM t').get(), { n: 0 });
}
{
    const db = new Database(), bytes = new Uint8Array([1, 2, 3]), blob = { t: 'blob', v: bytes }, shared = new SharedArrayBuffer(3);
    new Uint8Array(shared).set(bytes);
    const query = db.query('SELECT typeof(?1) AS t, ?1 AS v');
    same('buffers', [query.get(bytes.buffer), query.get([bytes.buffer]), query.get(shared), query.get(new ArrayBuffer(0))], [blob, blob, blob, { t: 'blob', v: new Uint8Array(0) }]);
    same('arguments object', (function () { return db.query('SELECT ? AS a, ? AS b').get(arguments); })(5, 6), { a: 5, b: 6 });
    same('the rest is ignored', db.query('SELECT $a AS a').get({ $a: 4 }, 'ignored'), { a: 4 });
    const bind = (value) => db.prepare('SELECT ? AS a', value).get()?.a;
    same('prepare', [bind('x'), bind(5), bind(5n), bind(true), bind(['y']), bind(undefined), bind(null)], ['x', 5, 5, 1, 'y', null, null]);
    same('prepare, named', db.prepare('SELECT $a AS a', { $a: 'z' }).get(), { a: 'z' });
    same('prepare, dropped', [db.prepare('SELECT 1 AS a', 'x').get(), db.prepare('SELECT ? AS a, ? AS b', 5).get()], [{ a: 1 }, { a: null, b: null }]);
    fails('prepare, list', () => db.prepare('SELECT 1 AS a', [5]), 'Error', 'SQLite query expected 0 values, received 1');
}
console.log(n, 'checks,', wrong, 'wrong');
