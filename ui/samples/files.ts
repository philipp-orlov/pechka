import { Glob } from "bun";

await Bun.write("stove.json", JSON.stringify({ warm: true, tiles: 18 }));

const file = Bun.file("stove.json"); // nothing is read yet
console.log(file.size, file.type);
console.log(await file.json());

for await (const path of new Glob("data/*.csv").scan(".")) {
  const [head, ...rows] = (await Bun.file(path).text()).trim().split("\n");
  console.log(path, head, rows.length, "rows");
}

await file.delete();
