import { Database } from 'bun:sqlite';
const db = new Database(':memory:');
db.run('create table t (a integer primary key, b text)');
const insert = db.prepare('insert into t (b) values (?)');
db.transaction(() => { for (let i = 0; i < 100; i++) insert.run('x' + i); })();
db.query('select * from t where a > ? order by b').all(50);
db.query('select count(*) as n, b from t group by a % 10').get();
