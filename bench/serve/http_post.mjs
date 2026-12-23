import http from 'node:http';
// node:http, the long way: the request read as a stream, the response in two writes.
http.createServer(async (req, res) => { let n = 0; for await (const c of req) n += c.length; res.setHeader('Content-Length', 11); res.write('Hello '); res.end('World'); }).listen(Number(process.env.PORT));
