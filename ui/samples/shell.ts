import { $ } from "bun";

const file = "two words.txt"; // passed as one argument, with no quotes
await $`printf "birch\noak\nbirch\n" > ${file}`;

const kinds = await $`cat ${file} | sort | uniq`.text();
console.log(kinds.trim().split("\n"));

const { exitCode, stderr } = await $`cat missing.txt`.nothrow().quiet();
console.log(exitCode, stderr.toString().trim());

await $`rm ${file}`;
