// Run by tests/run_serve_test.sh (it has no .out file: the run_js_tests.sh pass skips it).
const server = Bun.serve({
    port: 0,
    routes: {
        '/static': new Response('static hi', { headers: { 'x-static': '1' } }),
        '/users/:id': (req) => Response.json({ id: req.params.id }),
        '/api/*': { GET: () => new Response('api get'), POST: async (req) => new Response('posted ' + (await req.text())) },
    },
    async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/throw') throw new Error('boom');
        if (url.pathname === '/stop') { setTimeout(() => srv.stop(), 1); return new Response('bye'); }
        await Bun.sleep(1);
        return new Response(`${req.method} ${url.pathname}${url.search} ${srv.requestIP(req).family}`);
    },
    error(e) { return new Response('handled: ' + e.message, { status: 500 }); },
});
console.log('listening', server.port > 0);
require('fs').writeFileSync(process.argv[2], String(server.port));
