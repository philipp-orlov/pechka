const out = [];
const T = async (name, f) => { let r; try { r = await f(); } catch (e) { r = e instanceof TypeError ? 'TypeError' : 'threw ' + (e && e.message || e); } out.push(name + ': ' + r); };
const from = (results, more) => ({ [Symbol.asyncIterator]() { let i = 0; return { next() { return results[i++]; }, ...more }; } });
const sum = async (it) => { let s = ''; for await (const x of it) s += x + ','; return s; };
(async () => {
    await T('null', () => sum(null));
    await T('undefined', () => sum(undefined));
    await T('no iterator', () => sum({}));
    await T('method is no function', () => sum({ [Symbol.asyncIterator]: 1 }));
    await T('null method, sync one', () => sum({ [Symbol.asyncIterator]: null, [Symbol.iterator]() { return [1, 2][Symbol.iterator](); } }));
    await T('iterator is no object', () => sum({ [Symbol.asyncIterator]() { return 1; } }));
    await T('no next', () => sum({ [Symbol.asyncIterator]() { return {}; } }));
    await T('result is no object', () => sum(from([Promise.resolve(1)])));
    await T('results that are no promises', () => sum(from([{ value: 1 }, { value: 2, done: 0 }, { value: 3, done: 'yes' }])));
    await T('a value that is a promise', async () => { for await (const x of from([{ value: Promise.resolve(1) }])) return x instanceof Promise; });
    await T('sync: a value that is a promise', () => sum([Promise.resolve(1), 2]));
    await T('sync: a rejected one', () => sum([1, Promise.reject(new Error('no'))]));
    await T('a rejected next', () => sum(from([{ value: 1 }, Promise.reject(new Error('later'))], { return() { out.push('not closed'); return {}; } })));
    await T('break closes', async () => { const log = []; for await (const x of from([{ value: 1 }], { return() { log.push('closed'); return Promise.resolve({}); } })) { log.push(x); break; } return log.join(); });
    await T('return closes', async () => { const log = []; await (async () => { for await (const x of from([{ value: 1 }], { return() { log.push('closed'); return {}; } })) return x; })(); return log.join(); });
    await T('close gives no object', async () => { for await (const x of from([{ value: 1 }], { return() { return 1; } })) break; return 'none'; });
    await T('a throw in the body wins', async () => { for await (const x of from([{ value: 1 }], { return() { throw new Error('close'); } })) throw new Error('body'); });
    await T('what is read, and how often', async () => {
        const log = [];
        const source = {
            get [Symbol.asyncIterator]() { log.push('method'); return function () { log.push(this === source); return iterator; }; },
            get [Symbol.iterator]() { log.push('sync'); },
        };
        let n = 0;
        const iterator = { get next() { log.push('next'); return function () { log.push(this === iterator); return { get done() { log.push('done'); return n++ === 1; }, get value() { log.push('value'); return n; } }; }; } };
        for await (const x of source) log.push(x);
        return log.join();
    });
    await T('patterns and labels', async () => { let s = ''; outer: for await (const { a, b: [c] = [9] } of from([{ value: { a: 1, b: [2] } }, { value: { a: 3 } }, { value: { a: 5 } }, { done: true }])) { for (;;) { if (a === 3) continue outer; s += a + ':' + c + ' '; break; } } return s; });
    await T('many, of several shapes', async () => {
        async function* gen(n) { for (let i = 0; i < n; i++) yield i; }
        const own = (n) => { let i = 0; return { [Symbol.asyncIterator]() { return this; }, next: async () => ({ done: i >= n, value: i++ }) }; };
        let s = 0; const read = async (it) => { for await (const x of it) s += x; };
        for (let k = 0; k < 300; k++) { await read(gen(20)); await read(own(20)); await read([1, 2, 3]); }
        try { await read(from([{ value: 1 }, 7])); } catch (e) { s += ' ' + e.name; }
        return s;
    });
    console.log(out.join('\n'));
})();
