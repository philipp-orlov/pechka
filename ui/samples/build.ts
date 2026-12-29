const result = await Bun.build({
  entrypoints: ["./basket.ts"],
  target: "browser",
  format: "esm",
  minify: true,
});

for (const artifact of result.outputs) {
  console.log(artifact.kind, artifact.path, artifact.size, "bytes");
}
