# pechka examples

Small programs that show how to use pechka. Each one runs the same way with Bun.

| Example | What it shows |
|---|---|
| [hello](hello/hello.ts) | TypeScript with no build step, `process.argv`, Bun's shell (`$`), `Bun.write` and `Bun.file` |
| [todo-api](todo-api/server.ts) | A web API: `Bun.serve` routes with parameters and methods, JSON, `bun:sqlite` |
| [cli](cli/wc.ts) | A command line tool: `node:util` `parseArgs`, files, exit codes |
| [chat](chat/chat.ts) | WebSockets: `server.upgrade`, per-socket data, publish and subscribe |

## Run an example

1. Build pechka (see the main [README](../README.md#build)).
2. Run the program with pechka:

   ```
   pechka examples/hello/hello.ts Ada
   ```

## Make a web API

1. Start the server:

   ```
   pechka examples/todo-api/server.ts
   ```

2. Add a todo, list the todos, mark one as done, and delete it:

   ```
   curl -s localhost:3000/api/todos -d '{"title":"buy milk"}'
   curl -s localhost:3000/api/todos
   curl -s -X PATCH localhost:3000/api/todos/1 -d '{"done":true}'
   curl -s -X DELETE localhost:3000/api/todos/1
   ```

3. To keep the todos in a file, set `TODO_DB`. To use another port, set `PORT`:

   ```
   TODO_DB=todos.db PORT=8080 pechka examples/todo-api/server.ts
   ```

## Compile a program to one executable

`pechka build --compile` bundles the program and its imports into a copy of pechka. The output is one file that runs
on a Linux machine of the same CPU type, with no pechka, Bun or Node installed. Like pechka itself, it needs only the C
and C++ runtimes of the system.

1. Compile the web API:

   ```
   pechka build --compile examples/todo-api/server.ts --outfile todo-api
   ```

2. Copy `todo-api` to any directory or machine, and run it:

   ```
   PORT=8080 ./todo-api
   ```

3. Compile the command line tool in the same way:

   ```
   pechka build --compile examples/cli/wc.ts --outfile wc
   ./wc --top 3 README.md
   ```

Every argument goes to the program: `./wc --help` is the program's help, not pechka's. As in Bun, `process.argv` is
`["bun", "/$bunfs/root/wc", ...arguments]`, and `process.execPath` is the path of the executable. Set `BUN_BE_BUN=1` to make the executable act as pechka itself.

By default the executable holds the compiled code of the whole program, so it starts with no parse. Add
`--no-bytecode` to keep only the source: a smaller file that compiles each function at its first call.

Not yet in `--compile`: files embedded beside the code (`import f from "./logo.png" with { type: "file" }` stops the
build with an error), executables for another CPU or system (`--target=bun-linux-x64`), and `--compile-exec-argv`.
`__filename` in a compiled program is `/$bunfs/root/<name>`; Bun gives the path of the source file.

`tests/run_compile_test.sh` compiles the `cli` and `todo-api` examples, runs them from another directory, and checks
their output.
