import express from "express";
import type { AddressInfo } from "node:net";

const app = express();
app.use(express.json());
app.get("/hello/:name", (req, res) => {
  res.json({ hello: req.params.name });
});

const listener = app.listen(0, async () => {
  const { port } = listener.address() as AddressInfo;
  const res = await fetch(`http://localhost:${port}/hello/ada`);
  console.log(res.headers.get("x-powered-by"), await res.json());
  listener.closeAllConnections();
  listener.close();
});
