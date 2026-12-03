// The channel between a process and a child started with stdio 'ipc' (child_process.fork): messages as lines of JSON
// over a Unix domain socket. The parent listens on a path of its own and gives it in PECHKA_IPC_PATH; the child
// connects when it starts. (libsys starts a child with three descriptors, so a fourth cannot be handed down.)
'use strict';
const { makeError } = require('internal/errors');

const kEnv = 'PECHKA_IPC_PATH';
let serial = 0;

/// The two ends share this: `owner` (a ChildProcess, or process) gets `connected`, 'message' and 'disconnect'.
class Channel {
    constructor(owner) {
        this.owner = owner;
        this.socket = null;
        this.queue = [];  // sends made before the other side connected
        this.closed = false;
        this.pending = '';
    }
    attach(socket) {
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.on('data', (text) => this.read(text));
        socket.on('error', () => {});
        socket.on('close', () => this.close());
        for (const [line, cb] of this.queue) this.write(line, cb);
        this.queue = [];
    }
    read(text) {
        this.pending += text;
        for (let end; (end = this.pending.indexOf('\n')) >= 0;) {
            const line = this.pending.slice(0, end);
            this.pending = this.pending.slice(end + 1);
            const message = JSON.parse(line);
            // (Node's own messages, as cluster's, have a `cmd` that starts with NODE_.)
            const internal_ = message !== null && typeof message === 'object' && typeof message.cmd === 'string' && message.cmd.startsWith('NODE_');
            this.owner.emit(internal_ ? 'internalMessage' : 'message', message, undefined);
        }
    }
    write(line, cb) {
        this.socket.write(line, (e) => { if (cb) cb(e || null); });
    }
    send(message, cb) {
        if (this.closed) {
            const e = makeError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed');
            if (cb) process.nextTick(cb, e);
            else process.nextTick(() => this.owner.emit('error', e));
            return false;
        }
        const text = JSON.stringify(message);
        if (text === undefined) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "message" argument must be one of type string, object, number, or boolean. Received undefined');
        if (this.socket) this.write(text + '\n', cb);
        else this.queue.push([text + '\n', cb]);
        return true;
    }
    disconnect() {
        if (this.closed) return;
        if (this.socket) this.socket.end();
        this.close();
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        this.owner.connected = false;
        process.nextTick(() => this.owner.emit('disconnect'));
    }
}

/// The parent's side: a path for the child to connect to (put in `env`), and `child` gets send and disconnect.
function serve(child, env) {
    const net = require('node/net');
    const path = require('node/path').join(require('node/os').tmpdir(), `pechka-ipc-${process.pid}-${++serial}.sock`);
    const channel = new Channel(child);
    const server = net.createServer((socket) => {
        server.close();  // one child: the path goes with the server
        channel.attach(socket);
    });
    server.listen(path);
    server.unref();
    child.on('exit', () => { if (!channel.socket) { server.close(); channel.close(); } });
    env.push(`${kEnv}=${path}`);
    child.connected = true;
    child.channel = channel;
    return channel;
}

/// The child's side, at the start of a process that has PECHKA_IPC_PATH: process.send, process.disconnect,
/// 'message'. The channel keeps the process running only while something listens for messages.
function connectParent() {
    const path = native.getenv(kEnv);
    native.unsetenv(kEnv);
    const channel = new Channel(process);
    const socket = require('node/net').connect(path);
    channel.attach(socket);
    socket.unref();
    let listeners = 0, writes = 0;
    const update = () => { if (listeners > 0 || writes > 0) socket.ref(); else socket.unref(); };
    process.on('newListener', (name) => { if (name === 'message' || name === 'disconnect') { listeners++; update(); } });
    process.on('removeListener', (name) => { if (name === 'message' || name === 'disconnect') { listeners--; update(); } });
    process.connected = true;
    process.channel = { ref() { listeners++; update(); }, unref() { listeners--; update(); } };
    process.send = function send(message, handle, options, callback) {
        const cb = [handle, options, callback].find((a) => typeof a === 'function');
        writes++;
        update();
        return channel.send(message, (e) => { writes--; update(); if (cb) cb(e); });
    };
    process.disconnect = function disconnect() { channel.disconnect(); };
}

module.exports = { serve, connectParent, kEnv };
