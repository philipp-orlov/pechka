const child = Bun.spawn(["sort", "-r"], { stdin: "pipe" });
child.stdin.write("birch\noak\nalder\n");
child.stdin.end();
console.log((await new Response(child.stdout).text()).trim().split("\n"));
console.log("exit code", await child.exited);

// The same child on a real terminal: colors, sizes and prompts work.
const shell = Bun.spawn(["sh", "-c", "tty -s && stty size"], {
  terminal: { cols: 90, rows: 30, data: (_, text) => process.stdout.write(text) },
});
await shell.exited;
