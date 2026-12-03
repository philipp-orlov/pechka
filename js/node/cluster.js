// node:cluster: workers are children made by child_process.fork, with messages both ways. A worker does not share
// the primary's listening sockets: each worker that listens binds for itself.
'use strict';
const EventEmitter = require('node/events');

const cluster = new EventEmitter();
const kWorkerId = process.env.NODE_UNIQUE_ID;

function Worker(options) {
    if (!(this instanceof Worker)) return new Worker(options);
    EventEmitter.call(this);
    if (options === null || typeof options !== 'object') options = {};
    this.exitedAfterDisconnect = undefined;
    this.state = options.state || 'none';
    this.id = options.id | 0;
    if (options.process) {
        this.process = options.process;
        this.process.on('error', (code, signal) => this.emit('error', code, signal));
        this.process.on('message', (message, handle) => this.emit('message', message, handle));
    }
}
Object.setPrototypeOf(Worker.prototype, EventEmitter.prototype);
Object.setPrototypeOf(Worker, EventEmitter);
Worker.prototype.kill = function () { this.destroy.apply(this, arguments); };
Worker.prototype.send = function () { return this.process.send.apply(this.process, arguments); };
Worker.prototype.isDead = function () { return this.process.exitCode != null || this.process.signalCode != null; };
Worker.prototype.isConnected = function () { return this.process.connected; };
Worker.prototype.disconnect = function () {
    this.exitedAfterDisconnect = true;
    this.state = 'disconnecting';
    if (kWorkerId === undefined) this.process.send({ cmd: 'NODE_CLUSTER_disconnect' });
    else process.disconnect();
    return this;
};
Worker.prototype.destroy = function (signal) {
    this.exitedAfterDisconnect = true;
    if (kWorkerId === undefined) this.process.kill(signal || 'SIGTERM');
    else process.exit(0);
};

cluster.isWorker = kWorkerId !== undefined;
cluster.isPrimary = cluster.isMaster = !cluster.isWorker;
cluster.Worker = Worker;

if (cluster.isWorker) {
    // The worker's side: the one worker this process is.
    delete process.env.NODE_UNIQUE_ID;
    const worker = new Worker({ id: Number(kWorkerId), process, state: 'online' });
    cluster.worker = worker;
    process.on('internalMessage', (message) => { if (message.cmd === 'NODE_CLUSTER_disconnect') worker.disconnect(); });
    process.once('disconnect', () => {
        worker.emit('disconnect');
        // (A worker that did not ask for the disconnect lost its primary.)
        if (!worker.exitedAfterDisconnect) process.exit(0);
    });
    process.send({ cmd: 'NODE_CLUSTER_online' });
} else {
    cluster.workers = {};
    cluster.settings = {};
    cluster.SCHED_NONE = 1;
    cluster.SCHED_RR = 2;
    cluster.schedulingPolicy = cluster.SCHED_RR;
    let ids = 0;

    cluster.setupMaster = cluster.setupPrimary = function (options) {
        const settings = Object.assign({ args: process.argv.slice(2), exec: process.argv[1], execArgv: process.execArgv, silent: false }, cluster.settings, options);
        cluster.settings = settings;
        process.nextTick(() => cluster.emit('setup', settings));
    };

    cluster.fork = function (env) {
        cluster.setupPrimary();
        const id = ++ids;
        const settings = cluster.settings;
        const child = require('node/child_process').fork(settings.exec, settings.args, {
            cwd: settings.cwd, env: Object.assign({}, process.env, env, { NODE_UNIQUE_ID: String(id) }), silent: settings.silent,
            execArgv: settings.execArgv, stdio: settings.stdio, gid: settings.gid, uid: settings.uid,
        });
        const worker = new Worker({ id, process: child });
        cluster.workers[id] = worker;
        worker.on('message', (message, handle) => cluster.emit('message', worker, message, handle));
        child.on('internalMessage', (message) => {
            if (message.cmd !== 'NODE_CLUSTER_online') return;
            worker.state = 'online';
            worker.emit('online');
            cluster.emit('online', worker);
        });
        child.once('disconnect', () => {
            worker.state = 'disconnected';
            delete cluster.workers[id];
            worker.emit('disconnect');
            cluster.emit('disconnect', worker);
        });
        child.once('exit', (code, signal) => {
            worker.state = 'dead';
            worker.exitedAfterDisconnect = Boolean(worker.exitedAfterDisconnect);
            delete cluster.workers[id];
            worker.emit('exit', code, signal);
            cluster.emit('exit', worker, code, signal);
        });
        process.nextTick(() => cluster.emit('fork', worker));
        return worker;
    };

    cluster.disconnect = function (callback) {
        const workers = Object.values(cluster.workers);
        let left = workers.length;
        const done = () => { if (callback) callback(); };
        if (left === 0) return void process.nextTick(done);
        for (const worker of workers) {
            worker.once('disconnect', () => { if (--left === 0) done(); });
            worker.disconnect();
        }
    };
}

module.exports = cluster;
