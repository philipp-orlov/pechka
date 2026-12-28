// The memory that Bun.Image keeps for the next picture goes back soon after the last one, and does not hold the process.
const rss = () => process.memoryUsage.rss() / 1048576;
const small = await new Bun.Image(await Bun.file(import.meta.dir + '/fixtures/image/noise420.jpg').bytes()).resize(10).bytes();
const before = rss();
const jpeg = await new Bun.Image(small).resize(2500, 2500).jpeg().bytes();
await new Bun.Image(jpeg).rotate(90).jpeg().bytes();
let left = 100;
while (rss() - before > 20 && --left > 0) await Bun.sleep(100);
console.log('given back', left > 0);
await new Bun.Image(jpeg).resize(100).bytes();
console.log('and again', true);
