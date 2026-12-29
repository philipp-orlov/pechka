const photo = Bun.file("data/tile.png");
console.log(await new Bun.Image(photo).metadata());

const thumb = await new Bun.Image(photo)
  .resize(64, 64)
  .rotate(90)
  .jpeg({ quality: 80 })
  .bytes();

console.log(await new Bun.Image(thumb).metadata());
