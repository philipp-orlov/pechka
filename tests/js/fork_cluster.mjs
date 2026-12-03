// child_process.fork with its IPC channel, and node:cluster on it. The children say what they see in messages: one
// process writes the output.
import { fork } from 'node:child_process';
import cluster from 'node:cluster';
import EventEmitter from 'node:events';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

if (process.argv[2] === 'forked') {
    process.on('message', (m) => {
        if (m.bye) process.disconnect();
        else process.send({ echo: m });
    });
    process.on('disconnect', () => { /* the parent sees it too */ });
    process.send({ ready: [process.connected, typeof process.send, typeof process.disconnect, typeof process.channel, process.argv.slice(2), process.env.FROM_PARENT] });
} else if (cluster.isWorker) {
    process.on('message', (m) => process.send({ done: m.reply, in: [cluster.isWorker, cluster.isPrimary, cluster.worker.id, typeof process.env.NODE_UNIQUE_ID, process.env.EXTRA] }));
    process.send({ hello: 'hi' });
} else {
    // ---- fork ----
    await new Promise((resolve) => {
        const child = fork(self, ['forked', 'x'], { env: { ...process.env, FROM_PARENT: 'yes' } });
        console.log(child.connected, typeof child.send, typeof child.channel, child.spawnargs.length, child.stdout, child.stdio.length, typeof child.pid);
        child.on('message', (m, handle) => {
            console.log('parent got', m, handle);
            if (m.ready) console.log('send', child.send({ n: 1, s: 'x', a: [1, null], u: undefined, d: new Date(0), long: 'y'.repeat(100000).length }));
            else child.send({ bye: true });
        });
        child.on('disconnect', () => console.log('disconnect', child.connected));
        child.on('exit', (code, signal) => {
            console.log('exit', code, signal);
            child.on('error', (e) => { console.log('send after the end:', e.code, e.message); resolve(); });
            child.send('late');
        });
    });
    await new Promise((resolve) => {
        const silent = fork(self, ['forked'], { silent: true });
        console.log(typeof silent.stdout.on, typeof silent.stdin.write, silent.stdio.length);
        silent.on('message', () => silent.disconnect());
        silent.on('exit', (code) => { console.log('silent exit', code); resolve(); });
    });
    try { fork(self, [], { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { console.log(e.code, e.message); }

    // ---- cluster ----
    console.log(cluster instanceof EventEmitter, Object.keys(cluster).filter((k) => k[0] !== '_'), cluster.isPrimary, cluster.isMaster, cluster.isWorker,
        cluster.worker, cluster.schedulingPolicy, cluster.SCHED_NONE, cluster.SCHED_RR);
    cluster.once('setup', (s) => console.log('setup', Object.keys(s), s.args, s.exec === self, s.execArgv, s.silent));
    cluster.setupPrimary({ args: ['a'] });
    console.log(Object.keys(cluster.settings), cluster.setupMaster === cluster.setupPrimary);
    await new Promise((r) => setTimeout(r, 10));
    cluster.on('fork', (w) => console.log('fork', w.id));
    cluster.on('online', (w) => console.log('online', w.id, w.isConnected(), w.isDead()));
    cluster.on('message', (w, m) => console.log('cluster message', w.id, Object.keys(m)));
    cluster.on('disconnect', (w) => console.log('cluster disconnect', w.id));
    await new Promise((resolve) => {
        cluster.on('exit', (w, code, signal) => { console.log('exit', w.id, code, signal, w.exitedAfterDisconnect, Object.keys(cluster.workers)); resolve(); });
        const worker = cluster.fork({ EXTRA: 'e' });
        console.log(worker instanceof cluster.Worker, worker instanceof EventEmitter, worker.id, typeof worker.process.pid, Object.keys(cluster.workers));
        worker.on('message', (m) => {
            console.log('worker message', m);
            if (m.done) worker.disconnect();
            else worker.send({ reply: m.hello });
        });
        worker.on('disconnect', () => console.log('worker disconnect'));
        worker.on('exit', (code) => console.log('worker exit', code));
    });
    console.log(new cluster.Worker({ id: 7, state: 'x' }).id, cluster.Worker({ state: 'y' }).state);
    cluster.disconnect(() => console.log('all disconnected'));
}
