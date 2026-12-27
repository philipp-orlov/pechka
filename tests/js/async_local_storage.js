const { AsyncLocalStorage, AsyncResource } = require('async_hooks');
const als = new AsyncLocalStorage();
const other = new AsyncLocalStorage();
const log = [];
const note = (what) => log.push(`${what}=${als.getStore()}/${other.getStore()}`);

async function request(id) {
    note(`start ${id}`);
    await null;
    note(`await ${id}`);
    await new Promise((r) => setTimeout(r, id === 1 ? 40 : 1));  // (apart by more than Windows' timer tick)
    note(`timer ${id}`);
    setImmediate(() => note(`immediate ${id}`));
    process.nextTick(() => note(`tick ${id}`));
    queueMicrotask(() => note(`micro ${id}`));
    return other.run(`o${id}`, async () => { await null; note(`nested ${id}`); });
}
note('outside');
const done = Promise.all([als.run('r1', request, 1), als.run('r2', request, 2)]);
note('after run');
let bound;
als.run('bound', () => { bound = AsyncResource.bind(() => note('bound')); });
const snapshot = als.run('snap', () => AsyncLocalStorage.snapshot());
// A store of undefined or null is a store: inside another it hides that one.
als.run('outer', () => { als.run(undefined, () => note('undefined')); als.run(null, () => note('null')); other.run('o', () => als.exit(() => note('left'))); });
als.enterWith('entered');
note('enterWith');
done.then(() => {
    bound();
    snapshot(() => note('snapshot'));
    als.exit(() => note('exit'));
    setTimeout(() => {
        console.log(log.join('\n'));
    }, 10);
});
