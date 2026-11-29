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
