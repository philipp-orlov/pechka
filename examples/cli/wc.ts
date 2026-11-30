// A command line tool: counts the lines, words and bytes of files, as `wc` does, and the most common words.
//
//   pechka examples/cli/wc.ts README.md
//   pechka build --compile examples/cli/wc.ts --outfile wc && ./wc README.md
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    top: { type: "string", short: "t", default: "5" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});

if (values.help || positionals.length === 0) {
  console.log("usage: wc [--top N] <file...>");
  process.exit(positionals.length === 0 && !values.help ? 1 : 0);
}

const counts = new Map<string, number>();
let totals = { lines: 0, words: 0, bytes: 0 };

for (const path of positionals) {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    console.error(`wc: ${path}: no such file`);
    process.exitCode = 1;
    continue;
  }
  const text = await file.text();
  const words = text.match(/[\p{L}\p{N}']+/gu) ?? [];
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  for (const w of words) counts.set(w.toLowerCase(), (counts.get(w.toLowerCase()) ?? 0) + 1);
  console.log(`${String(lines).padStart(8)}${String(words.length).padStart(8)}${String(file.size).padStart(10)} ${path}`);
  totals = { lines: totals.lines + lines, words: totals.words + words.length, bytes: totals.bytes + file.size };
}

if (positionals.length > 1)
  console.log(`${String(totals.lines).padStart(8)}${String(totals.words).padStart(8)}${String(totals.bytes).padStart(10)} total`);

const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, Number(values.top));
if (top.length) console.log("most common:", top.map(([w, n]) => `${w} (${n})`).join(", "));
