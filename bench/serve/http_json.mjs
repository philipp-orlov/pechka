// node:http: a header and JSON.
import http from 'node:http';
http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ hello: 'world', url: req.url })); }).listen(Number(process.env.PORT));
