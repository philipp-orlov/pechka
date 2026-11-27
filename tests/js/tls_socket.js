// node:tls client sockets: tls.connect to a host, a refused self-signed certificate, and STARTTLS over a plain
// net.Socket (as pg does), against https.createServer.
const tls = require('tls'), net = require('net'), https = require('https'), fs = require('fs');
const dir = __dirname + '/fixtures/';
const server = https.createServer({ cert: fs.readFileSync(dir + 'test-cert.pem'), key: fs.readFileSync(dir + 'test-key.pem') }, (req, res) => res.end('tls ok ' + req.url));
server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const s = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        console.log('secureConnect', s.encrypted);
        s.write('GET /direct HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    });
    let text = '';
    s.on('data', (d) => (text += d));
    s.on('end', () => {
        console.log('direct:', text.split('\r\n\r\n')[1]);
        const bad = tls.connect({ host: '127.0.0.1', port });
        bad.on('error', (e) => {
            console.log('verify:', e.code);
            // STARTTLS: a plain socket first, then TLS over it.
            const plain = net.connect(port, '127.0.0.1', () => {
                const up = tls.connect({ socket: plain, servername: 'localhost', rejectUnauthorized: false }, () => {
                    up.write('GET /upgraded HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
                });
                let t2 = '';
                up.on('data', (d) => (t2 += d));
                up.on('end', () => { console.log('starttls:', t2.split('\r\n\r\n')[1]); server.close(); });
            });
        });
    });
});
