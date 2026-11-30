// The first program: TypeScript runs as it is, with no build step.
//
//   pechka examples/hello/hello.ts Ada
import { $ } from "bun";
import os from "node:os";

const name: string = process.argv[2] ?? "world";
console.log(`Hello, ${name}!`);
console.log(`Bun API ${Bun.version} on ${os.platform()}/${os.arch()}`);

// Bun's shell: a command with its output as text.
const files = await $`ls ${import.meta.dir}`.text();
console.log("files here:", files.trim().split("\n").join(", "));

// A file: write it and read it back.
const path = `${os.tmpdir()}/pechka-hello.txt`;
await Bun.write(path, `written at ${new Date().toISOString()}\n`);
console.log("read back:", (await Bun.file(path).text()).trim());
