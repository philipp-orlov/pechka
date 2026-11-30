// A small web API: a todo list in SQLite, served over HTTP with Bun.serve routes.
//
//   pechka examples/todo-api/server.ts
//   curl -s localhost:3000/api/todos -d '{"title":"buy milk"}'
//   curl -s localhost:3000/api/todos
//   curl -s -X PATCH localhost:3000/api/todos/1 -d '{"done":true}'
//   curl -s -X DELETE localhost:3000/api/todos/1
//
// Settings: PORT (3000), TODO_DB (an in-memory database when not set).
import { Database } from "bun:sqlite";

interface Todo {
  id: number;
  title: string;
  done: boolean;
  created: string;
}

const db = new Database(process.env.TODO_DB ?? ":memory:");
db.run(`CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (datetime('now'))
)`);

const listAll = db.query("SELECT * FROM todos ORDER BY id");
const getOne = db.query("SELECT * FROM todos WHERE id = ?");
const insert = db.query("INSERT INTO todos (title) VALUES (?) RETURNING *");
const setDone = db.query("UPDATE todos SET done = ? WHERE id = ? RETURNING *");
const setTitle = db.query("UPDATE todos SET title = ? WHERE id = ? RETURNING *");
const remove = db.query("DELETE FROM todos WHERE id = ?");

// SQLite has no boolean: 0 and 1 become false and true.
const toTodo = (row: any): Todo => ({ ...row, done: row.done === 1 });

const error = (status: number, message: string) => Response.json({ error: message }, { status });

async function body(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await req.json();
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  routes: {
    // A fixed response: made once, sent from native code for each request.
    "/health": new Response("ok"),

    "/api/todos": {
      GET: () => Response.json(listAll.all().map(toTodo)),
      POST: async (req) => {
        const input = await body(req);
        if (!input || typeof input.title !== "string" || input.title.trim() === "")
          return error(400, "title must be a string that is not empty");
        return Response.json(toTodo(insert.get(input.title.trim())), { status: 201 });
      },
    },

    "/api/todos/:id": {
      GET: (req) => {
        const row = getOne.get(Number(req.params.id));
        return row ? Response.json(toTodo(row)) : error(404, "no such todo");
      },
      PATCH: async (req) => {
        const id = Number(req.params.id);
        const input = await body(req);
        if (!input) return error(400, "the body must be a JSON object");
        let row: any = getOne.get(id);
        if (!row) return error(404, "no such todo");
        if (typeof input.done === "boolean") row = setDone.get(input.done ? 1 : 0, id);
        if (typeof input.title === "string") row = setTitle.get(input.title, id);
        return Response.json(toTodo(row));
      },
      DELETE: (req) => {
        const { changes } = remove.run(Number(req.params.id));
        return changes ? new Response(null, { status: 204 }) : error(404, "no such todo");
      },
    },
  },
  // Every other path.
  fetch: () => error(404, "not found"),
});

console.log(`todo API on http://localhost:${server.port}/api/todos`);
