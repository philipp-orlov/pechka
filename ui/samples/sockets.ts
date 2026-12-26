const server = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    data(socket, bytes) {
      socket.end(`echo: ${bytes.toString()}`);
    },
  },
});

await Bun.connect({
  hostname: "127.0.0.1",
  port: server.port,
  socket: {
    open: (socket) => void socket.write("hello"),
    data: (_, bytes) => console.log(bytes.toString()),
    close: () => server.stop(),
  },
});
