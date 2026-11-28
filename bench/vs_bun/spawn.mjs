// 300 short processes with Bun.spawnSync, 100 with Bun.spawn and their output read.
for (let i = 0; i < 300; i++) Bun.spawnSync(['true']);
let total = 0;
for (let i = 0; i < 100; i++) {
    const p = Bun.spawn(['echo', 'hello']);
    total += (await new Response(p.stdout).text()).length;
    await p.exited;
}
console.log(total);
