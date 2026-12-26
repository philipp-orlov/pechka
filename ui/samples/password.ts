const hash = await Bun.password.hash("correct horse");
console.log(hash.slice(0, 31) + "...");
console.log(await Bun.password.verify("correct horse", hash));
console.log(await Bun.password.verify("wrong horse", hash));

const hasher = new Bun.CryptoHasher("sha256");
hasher.update("a small ");
hasher.update("stove");
console.log(hasher.digest("hex"));

const token = Bun.CSRF.generate("a secret");
console.log(Bun.CSRF.verify(token, { secret: "a secret" }));
