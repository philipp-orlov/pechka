const http = require('http');
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
        if (req.url === '/json') {
            res.writeHead(201, { 'Content-Type': 'application/json', 'X-Custom': 'yes' });
            res.end(JSON.stringify({ method: req.method, body, ua: req.headers['user-agent'] !== undefined }));
            return;
        }
        res.setHeader('content-type', 'text/plain');
        res.statusCode = 404;
        res.write('not ');
        res.end('found ' + req.url);
    });
});
server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    const req = http.request({ host: '127.0.0.1', port, path: '/json', method: 'POST', headers: { 'Content-Type': 'text/plain' } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
            console.log(res.statusCode, res.headers['content-type'], res.headers['x-custom'], data);
            http.get(`http://127.0.0.1:${port}/missing?q=1`, (r2) => {
                let d2 = '';
                r2.on('data', (c) => (d2 += c));
                r2.on('end', () => {
                    console.log(r2.statusCode, d2);
                    http.get({ host: '127.0.0.1', port: 1, path: '/' }).on('error', (e) => {
                        console.log('error', e.code);
                        server.close(() => console.log('closed'));
                    });
                });
            });
        });
    });
    req.write('hello ');
    req.end('body');
});
