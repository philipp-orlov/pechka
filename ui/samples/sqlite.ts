import { Database } from "bun:sqlite";

const db = new Database(":memory:");
db.run("CREATE TABLE logs (id INTEGER PRIMARY KEY, wood TEXT, hours REAL)");

const insert = db.prepare("INSERT INTO logs (wood, hours) VALUES (?, ?)");
const insertAll = db.transaction((rows: [string, number][]) => {
  for (const row of rows) insert.run(...row);
});
insertAll([["birch", 3.5], ["oak", 6], ["birch", 4]]);

const byWood = db.query(
  "SELECT wood, count(*) AS n, sum(hours) AS hours FROM logs GROUP BY wood",
);
console.log(byWood.all());
