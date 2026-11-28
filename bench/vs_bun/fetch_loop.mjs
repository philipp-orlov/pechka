// A Bun.serve and 5,000 sequential fetches to it, plus 1,000 with 10 at a time.
const server = Bun.serve({ port: 0, fetch: (req) => new Response('hello ' + new URL(req.url).pathname) });
const url = `http://127.0.0.1:${server.port}/x`;
let n = 0;
for (let i = 0; i < 5000; i++) n += (await (await fetch(url)).text()).length;
for (let i = 0; i < 100; i++) {
    const rs = await Promise.all(Array.from({ length: 10 }, () => fetch(url).then((r) => r.text())));
    n += rs.length;
}
server.stop(true);
console.log(n);
