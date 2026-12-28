// The names of process.env, asked for again and again, follow each change: here, by a worker and in the shell.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

const names = () => Object.keys(process.env).filter((k) => k.startsWith('NAMES_')).sort().join();
if (!isMainThread) {
    process.env.NAMES_W = 'worker';
    parentPort.postMessage(names());
} else {
    console.log('[' + names() + ']');
    process.env.NAMES_A = 1;
    process.env.NAMES_B = '';
    console.log(names(), { ...process.env }.NAMES_A, JSON.stringify(Object.assign({}, process.env).NAMES_B));
    delete process.env.NAMES_A;
    console.log(names(), 'NAMES_A' in process.env, Object.getOwnPropertyDescriptor(process.env, 'NAMES_A'));
    console.log(Object.getOwnPropertyDescriptor(process.env, 'NAMES_B'));
    Object.defineProperty(process.env, 'NAMES_C', { value: 'c', writable: true, enumerable: true, configurable: true });
    console.log(names(), Object.entries(process.env).filter(([k]) => k === 'NAMES_C'));
    const list = Object.keys(process.env);
    list.length = 0;
    Reflect.ownKeys(process.env).pop();
    console.log(names());
    // A command's own variables stay its own.
    if (process.isBun) {
        const { $ } = Bun;
        const seen = await $`NAMES_D=d sh -c 'echo $NAMES_D $NAMES_C'; echo $NAMES_D.; export NAMES_E=e; sh -c 'echo $NAMES_E'`.text();
        console.log(JSON.stringify(seen), names());
    }
    const w = new Worker(new URL(import.meta.url));
    console.log(typeof (await new Promise((done) => w.once('message', done))));
    await w.terminate();
}
