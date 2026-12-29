const config = Bun.YAML.parse(`
stove:
  tiles: 18
  glaze: [cobalt, white]
`);
console.log(config);

console.log(Bun.TOML.parse('title = "pechka"\n[build]\nminify = true'));
console.log(Bun.JSON5.parse("{ warm: true, /* always */ months: 6, }"));
console.log(Bun.JSONL.parse('{"id":1}\n{"id":2}\n'));
console.log(Bun.semver.satisfies("1.5.0", "^1.4.0"));
