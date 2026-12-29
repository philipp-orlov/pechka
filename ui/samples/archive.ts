const archive = new Bun.Archive(
  { "readme.txt": "keep dry", "logs/birch.json": '{"hours":3.5}' },
  { compress: "gzip" },
);
await Bun.write("logs.tar.gz", archive);

const files = await new Bun.Archive(await Bun.file("logs.tar.gz").bytes()).files();
for (const [path, file] of files) console.log(path, await file.text());

await Bun.file("logs.tar.gz").delete();
