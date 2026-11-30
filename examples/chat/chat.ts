// A chat room over WebSockets: one page, and every message goes to everyone in the room (publish and subscribe).
//
//   pechka examples/chat/chat.ts
//   then open http://localhost:3001 in two browser windows
const page = `<!doctype html>
<title>pechka chat</title>
<style>body{font:16px system-ui;max-width:40em;margin:2em auto}#log{height:20em;overflow:auto;border:1px solid #ccc;padding:.5em}</style>
<div id="log"></div>
<form id="f"><input id="m" autocomplete="off" placeholder="message" autofocus> <button>Send</button></form>
<script>
  const ws = new WebSocket("ws://" + location.host + "/ws?name=" + encodeURIComponent(prompt("Your name?") || "guest"));
  ws.onmessage = (e) => { const p = document.createElement("p"); p.textContent = e.data; log.append(p); log.scrollTop = 1e9; };
  f.onsubmit = (e) => { e.preventDefault(); if (m.value) ws.send(m.value); m.value = ""; };
</script>`;

type Data = { name: string };

const server = Bun.serve<Data>({
  port: Number(process.env.PORT ?? 3001),
  routes: {
    "/": new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
  },
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws" && server.upgrade(req, { data: { name: url.searchParams.get("name") ?? "guest" } }))
      return; // the connection is a WebSocket now
    return new Response("not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      ws.subscribe("room");
      server.publish("room", `${ws.data.name} joined`);
    },
    message(ws, message) {
      server.publish("room", `${ws.data.name}: ${message}`);
    },
    close(ws) {
      ws.unsubscribe("room");
      server.publish("room", `${ws.data.name} left`);
    },
  },
});

console.log(`chat on http://localhost:${server.port}`);
