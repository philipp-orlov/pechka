// node:net: a server and clients on one process: echo, half-close (allowHalfOpen), addresses, pause and resume
// with a large transfer, a refused connect, setTimeout, server.close after the last connection.
const net = require('net');
const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    let got = 0;
    socket.on('data', (d) => {
        got += d.length;
        if (d.toString().startsWith('hello')) socket.write('echo: ' + d);
    });
    socket.on('end', () => { socket.end(`server got ${got} bytes`); });
});
server.listen(0, '127.0.0.1', () => {
    const { port, family } = server.address();
    console.log('listening', family, typeof port);
    const c = net.connect(port, '127.0.0.1', () => {
        console.log('connected', c.remoteAddress, c.remotePort === port, c.localAddress);
        c.write('hello there');
    });
    let text = '';
    c.setEncoding('utf8');
    c.on('data', (d) => {
        text += d;
        if (text === 'echo: hello there') c.end();
    });
    c.on('end', () => {
        console.log('client got:', text);
        big(port);
    });
});
function big(port) {
    const size = 8 * 1024 * 1024;
    const c = net.createConnection({ port, host: 'localhost' });
    c.on('connect', () => {
        c.write(Buffer.alloc(size, 7));
        c.end();
    });
    let reply = '';
    c.on('data', (d) => (reply += d));
    c.on('close', () => {
        console.log('big:', reply);
        refused();
    });
}
function refused() {
    const s = net.connect(1, '127.0.0.1');
    s.on('error', (e) => {
        console.log('refused:', e.code, e.syscall, e.address, e.port, e.message);
        const t = net.connect(server.address().port, '127.0.0.1');
        t.setTimeout(30, () => {
            console.log('timeout fired');
            t.destroy();
            server.close(() => console.log('server closed'));
        });
    });
}
