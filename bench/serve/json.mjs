// A fetch handler that reads the URL and answers with JSON.
Bun.serve({
    port: Number(process.env.PORT || 3000),
    fetch(req) { return Response.json({ message: 'Hello, World!', path: new URL(req.url).pathname }); },
});
