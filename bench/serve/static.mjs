// A static Response in routes (pechka answers it in C++, Bun in Zig).
Bun.serve({ port: Number(process.env.PORT || 3000), routes: { '/': new Response('Hello, World!') }, fetch() { return new Response('x'); } });
