// Bun.redis and RedisClient against a Redis server (tests/services/run.sh starts one): replies as Bun converts them.
import { RedisClient } from 'bun';

const url = process.env.REDIS_URL;
const show = (label, v) => console.log(label.padEnd(14), Bun.inspect(v).replace(/\s+/g, ' '));
const r = new RedisClient(url);
show('connected0', r.connected);
await r.connect();
show('connected1', r.connected);
await r.send('FLUSHDB', []);
show('set', await r.set('k', 'v1'));
show('get', await r.get('k'));
show('get none', await r.get('nope'));
show('getBuffer', await r.getBuffer('k'));
show('exists', await r.exists('k'));
show('exists none', await r.exists('nope'));
show('del', await r.del('k'));
show('incr', await r.incr('n'));
show('incrby', await r.incrby('n', 10));
show('decr', await r.decr('n'));
show('incrbyfloat', await r.incrbyfloat('n', 1.5));
show('append', await r.append('s', 'abc'));
show('strlen', await r.strlen('s'));
show('expire', await r.expire('s', 100));
show('ttl', await r.ttl('s'));
show('persist', await r.persist('s'));
show('ttl none', await r.ttl('nope'));
show('setex', await r.setex('e', 50, 'x'));
show('getdel', await r.getdel('e'));
show('mset', await r.mset('a', '1', 'b', '2'));
show('mget', await r.mget('a', 'b', 'zz'));
show('setnx', await r.setnx('a', '9'));
show('type', await r.type('a'));
show('hset', await r.hset('h', 'f1', 'v1', 'f2', 'v2'));
show('hmset', await r.hmset('h', ['f3', 'v3']));
show('hget', await r.hget('h', 'f1'));
show('hmget', await r.hmget('h', ['f1', 'nope']));
show('hgetall', await r.hgetall('h'));
show('hkeys', (await r.hkeys('h')).sort());
show('hlen', await r.hlen('h'));
show('hexists', await r.hexists('h', 'f1'));
show('hincrby', await r.hincrby('h', 'c', 5));
show('hincrbyfloat', await r.hincrbyfloat('h', 'c', 0.5));
show('hdel', await r.hdel('h', 'f1'));
show('lpush', await r.lpush('l', 'a', 'b'));
show('rpush', await r.rpush('l', 'c'));
show('lrange', await r.lrange('l', 0, -1));
show('llen', await r.llen('l'));
show('lpop', await r.lpop('l'));
show('rpop', await r.rpop('l'));
show('lindex', await r.lindex('l', 0));
show('sadd', await r.sadd('set', 'x', 'y'));
show('sismember', await r.sismember('set', 'x'));
show('smembers', (await r.smembers('set')).sort());
show('scard', await r.scard('set'));
show('srem', await r.srem('set', 'x'));
show('zadd', await r.zadd('z', 1, 'one', 2, 'two'));
show('zscore', await r.zscore('z', 'two'));
show('zrange', await r.zrange('z', 0, -1));
show('zrange ws', await r.zrange('z', 0, -1, 'WITHSCORES'));
show('zcard', await r.zcard('z'));
show('zrank', await r.zrank('z', 'two'));
show('keys', (await r.keys('*')).sort());
show('ping', await r.ping());
show('ping msg', await r.ping('hello'));
show('send list', await r.send('LRANGE', ['l', '0', '-1']));
show('send int', await r.send('DBSIZE', []));
show('number arg', await r.set('num', 42));
show('get num', await r.get('num'));
try { await r.send('INCR', ['a', 'b']); } catch (e) { show('error', [e.name, e.code, e.message]); }
try { await r.incr('s'); } catch (e) { show('wrongtype', [e.name, e.message]); }

// Pipelining: commands sent together come back in order.
const many = await Promise.all(Array.from({ length: 100 }, (_, i) => r.set('p' + i, String(i))));
show('pipeline', many.every((x) => x === 'OK'));
const got = await Promise.all(Array.from({ length: 100 }, (_, i) => r.get('p' + i)));
show('pipeline get', got.every((x, i) => x === String(i)));

// Replies settled as they are read: large values over several reads, kinds the JavaScript reads between plain ones,
// errors in a turn, single commands in a row, then turns of several, then a long turn that never drains.
{
    const big = 'x'.repeat(300000);
    await r.set('big', big);
    const turn = await Promise.allSettled([r.get('big'), r.get('a'), r.getBuffer('big'), r.hgetall('nohash'), r.send('NOSUCH', []), r.get('big'), r.incr('big'),
        r.exists('a'), r.get('a'), r.send('PING', ['é']), r.get('missing')]);
    show('mixed turn', turn.map((x) => (x.status === 'rejected' ? x.reason.code : typeof x.value === 'string' && x.value.length > 50 ? x.value.length
        : Buffer.isBuffer(x.value) ? 'buffer ' + x.value.length : x.value)));
    const singles = [];
    for (let i = 0; i < 300; i++) singles.push(await r.incr('single'));
    show('singles', [singles[0], singles[299], singles.every((x, i) => x === i + 1)]);
    const pairs = [];
    for (let i = 0; i < 100; i++) pairs.push(...await Promise.all([r.incr('pair'), r.incr('pair'), r.get('a')]));
    show('pairs', [pairs.length, pairs[297], pairs[298], pairs[299]]);
    let chain = [];
    const all = [];
    for (let round = 0; round < 30; round++) {
        chain = Array.from({ length: 1000 }, () => r.incr('chain'));
        all.push(...chain);
        await chain[0];  // the rest are still on their way: the next turn's commands go behind them
    }
    const values = await Promise.all(all);
    show('long turn', [values.length, values.every((x, i) => x === i + 1)]);
    show('after', await r.get('a'));
}

// Pub/sub on a second connection.
const sub = new RedisClient(url);
const messages = [];
const n = await sub.subscribe('chan', (message, channel) => messages.push([channel, message]));
show('subscribe', n);
show('publish', await r.publish('chan', 'hi'));
await Bun.sleep(50);
show('messages', messages);
await sub.unsubscribe('chan');
sub.close();

const d = await r.duplicate();
show('duplicate', await d.get('a'));
d.close();
r.close();
show('closed', r.connected);
try { await r.get('a'); } catch (e) { show('after close', [e.name, e.code]); }
