import { sql } from "bun"; // reads DATABASE_URL

const name = "Ada'; DROP TABLE users; --"; // a parameter, not text in the query

await sql`INSERT INTO users ${sql({ name, city: "Tula" })}`;

const users = await sql`
  SELECT id, name FROM users
  WHERE city IN ${sql(["Tula", "Suzdal"])}
  ORDER BY id LIMIT 10
`;

await sql.begin(async (tx) => {
  await tx`UPDATE accounts SET balance = balance - 5 WHERE id = ${1}`;
  await tx`UPDATE accounts SET balance = balance + 5 WHERE id = ${2}`;
}); // an error inside rolls both back
