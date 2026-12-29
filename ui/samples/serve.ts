const server = Bun.serve({
  port: 0,
  routes: {
    "/health": new Response("ok"),
    "/users/:id": (req) => Response.json({ id: Number(req.params.id) }),
    "/users": {
      POST: async (req) => Response.json(await req.json(), { status: 201 }),
    },
  },
  fetch: () => new Response("not found", { status: 404 }),
});

const user = await fetch(new URL("/users/7", server.url));
console.log(user.status, await user.json());

const made = await fetch(new URL("/users", server.url), {
  method: "POST",
  body: JSON.stringify({ name: "Ada" }),
});
console.log(made.status, await made.json());
await server.stop(true);
