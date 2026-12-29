const server = Bun.serve({
  port: 0,
  fetch(req, server) {
    if (server.upgrade(req)) return;
    return new Response("open a WebSocket here", { status: 426 });
  },
  websocket: {
    open: (ws) => void ws.subscribe("room"),
    message: (ws, text) => void server.publish("room", `someone: ${text}`),
  },
});

const socket = new WebSocket(server.url.href.replace("http", "ws"));
socket.onopen = () => socket.send("the stove is warm");
socket.onmessage = (event) => {
  console.log(event.data);
  socket.close();
  server.stop(true);
};
