// The timers are kept in lists, one for each delay: their order, and what happens to a list while it is worked off.
import { setTimeout as sleep } from 'node:timers/promises';
const log = [];
const say = (x) => () => log.push(x);

// Of the same delay in the order they were made, of others by the time they are due.
setTimeout(say('c5'), 5); setTimeout(say('a1'), 1); setTimeout(say('b1'), 1); setTimeout(say('a0'), 0); setTimeout(say('d5'), 5);
await sleep(20);
console.log(log.splice(0).join());

// One cleared by another of the same list, before and after it, and twice; one cleared by its number.
{
    let later;
    const first = setTimeout(say('first'), 2);
    setTimeout(() => { log.push('clears'); clearTimeout(first); clearTimeout(later); clearTimeout(later); }, 2);
    later = setTimeout(say('later'), 2);
    const byId = setTimeout(say('by id'), 2), byText = setTimeout(say('by text'), 2);
    clearTimeout(+byId);
    clearTimeout(String(+byText));
    setTimeout(say('last'), 2);
    await sleep(20);
    console.log(log.splice(0).join());
}

// One made while the list is worked off waits its time; an error does not stop the others.
{
    let turn = 0;
    process.once('uncaughtException', (e) => log.push(e.message));
    setTimeout(() => { turn = 1; setTimeout(() => log.push('new ' + turn), 2); }, 2);
    setTimeout(() => { throw new Error('thrown'); }, 2);
    setTimeout(() => { log.push('after'); setImmediate(() => { turn = 2; }); }, 2);
    await sleep(30);
    console.log(log.splice(0).join());
}

// refresh: later than one made after it; on one that is done, again.
{
    const t = setTimeout(say('refreshed'), 10);
    await sleep(5);
    setTimeout(say('between'), 6);
    t.refresh();
    await sleep(40);
    t.refresh();
    await sleep(40);
    clearTimeout(t);
    t.refresh();
    await sleep(20);
    console.log(log.splice(0).join());
}

// An interval that clears itself, and one that another clears.
await new Promise((done) => {
    let n = 0;
    const other = setInterval(say('other'), 100000);
    const t = setInterval(() => { log.push(++n); if (n === 3) { clearInterval(t); clearInterval(other); setTimeout(done, 5); } }, 1);
});
console.log(log.splice(0).join());

// ref and unref, and arguments.
{
    const t = setTimeout((...a) => log.push(...a), 1, 'x', 'y', 'z');
    console.log(t.hasRef(), t.unref().hasRef(), t.unref().hasRef(), t.ref().hasRef(), t.ref() === t);
    await sleep(10);
    console.log(log.splice(0).join(), t.hasRef());
    const i = setImmediate(say('never'));
    console.log(i.hasRef(), i.unref().hasRef(), i.ref().hasRef());
    clearImmediate(i);
    await sleep(2);
    console.log(log.length);
}

// Many of many delays, half of them cleared.
{
    const due = [], made = [];
    for (let k = 0; k < 2000; k++) {
        const ms = 1 + (k * 7919) % 23;
        made.push(setTimeout(() => due.push(k), ms));
    }
    for (let k = 0; k < 2000; k += 2)
        clearTimeout(made[k]);
    await sleep(60);
    const ms = (k) => 1 + (k * 7919) % 23;
    let sameListInOrder = true;
    const last = new Map();
    for (const k of due) {
        sameListInOrder &&= !(last.get(ms(k)) > k);
        last.set(ms(k), k);
    }
    console.log(due.length, due.every((k) => k % 2), sameListInOrder);
}

// A timer without a hold does not keep the program, one with it does.
setTimeout(() => console.log('not reached'), 50).unref();
setTimeout(() => console.log('end'), 10);
