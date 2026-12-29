import page from "./data/index.html"; // its scripts and styles are bundled

const server = Bun.serve({
  port: 0,
  development: false, // true: rebuild on a change and reload the browser
  routes: {
    "/": page,
    "/api/tiles": () => Response.json({ tiles: 18 }),
  },
});

const html = await (await fetch(server.url)).text();
console.log(html.replace(/-[a-z0-9]{8}\./g, "-[hash]."));
await server.stop(true);
