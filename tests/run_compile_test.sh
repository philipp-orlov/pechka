#!/bin/bash
# pechka build --compile: compile the examples, run the executables from another directory, check what they print.
# usage: tests/run_compile_test.sh path/to/pechka
PECHKA=$(realpath "$1")
EXAMPLES=$(realpath "$(dirname "$0")/../examples")
WORK=$(mktemp -d)
trap 'kill $server 2>/dev/null; rm -rf "$WORK"' EXIT
cd "$WORK" || exit 1
fail=0
check() {  # name expected actual
    if [ "$2" != "$3" ]; then
        echo "FAIL $1"
        diff <(printf '%s\n' "$2") <(printf '%s\n' "$3") | head -20
        fail=1
    fi
}

for flag in "" --no-bytecode; do
    "$PECHKA" build --compile $flag "$EXAMPLES/cli/wc.ts" --outfile wc >/dev/null || { echo "FAIL build wc $flag"; exit 1; }
    "$PECHKA" build --compile $flag "$EXAMPLES/todo-api/server.ts" --outfile todo >/dev/null || { echo "FAIL build todo $flag"; exit 1; }
    printf 'one two\ntwo three three\n' > words.txt
    mkdir -p elsewhere
    check "wc $flag" "       2       5        24 words.txt
most common: three (2), two (2)" "$(./wc --top 2 words.txt)"
    check "wc missing $flag" "wc: nofile: no such file
exit 1" "$(./wc nofile 2>&1; echo "exit $?")"
    echo 'console.log(JSON.stringify([process.argv, Bun.main, import.meta.url]))' > argv.js
    "$PECHKA" build --compile $flag argv.js --outfile elsewhere/argv >/dev/null || { echo "FAIL build argv $flag"; exit 1; }
    check "argv $flag" '[["bun","/$bunfs/root/argv","x","--help"],"/$bunfs/root/argv","file:///$bunfs/root/argv"]' "$(elsewhere/argv x --help | sed 's|file:///[A-Z]:/|file:///|')"  # (a Windows file URL names a drive)

    check "BUN_BE_BUN $flag" "3" "$(BUN_BE_BUN=1 elsewhere/argv -p '1 + 2')"

    # The executable reads a function from its code image at the first call: what is asked of one never called is the same.
    cat > names.js <<'EOF'
function never(a, b) {}
class K { static s() {} }
const o = { m() {}, f: function inner() {}, g: () => 1 };
let message;
try { K(); } catch (e) { message = e.message; }
console.log([never.name, never.length, o.m.name, o.f.name, o.g.name, K.name, K.s.name, never.bind(null).name, message].join('|'));
EOF
    "$PECHKA" build --compile $flag names.js --outfile elsewhere/names >/dev/null || { echo "FAIL build names $flag"; exit 1; }
    check "names $flag" "$("$PECHKA" names.js)" "$(elsewhere/names)"

    # Files imported as files are in the executable: under /$bunfs/root/ for Bun.file, node:fs, fetch and Bun.serve, and in
    # Bun.embeddedFiles. (The names carry a hash of the bytes.)
    mkdir -p assets
    printf 'hello asset\n' > assets/note.txt
    printf '{"k":1}' > assets/data.bin
    printf 'GIF89a' > assets/dot.gif
    cat > files.ts <<'EOF'
import note from "./assets/note.txt" with { type: "file" };
import data from "./assets/data.bin" with { type: "file" };
import dot from "./assets/dot.gif";
import fs from "node:fs";
console.log(JSON.stringify([note, data, dot]));
console.log(JSON.stringify(Bun.embeddedFiles.map((f) => [f.name, f.size, f.type, f instanceof Blob])), Bun.embeddedFiles === Bun.embeddedFiles);
console.log(Bun.embeddedFiles[0]);
const f = Bun.file(note);
console.log(f.size, f.type, f.name, JSON.stringify(await f.text()), await f.exists(), (await f.arrayBuffer()).byteLength, (await f.bytes()).length);
console.log(JSON.stringify(await Bun.file(data).json()), JSON.stringify(fs.readFileSync(note, "utf8")), fs.existsSync(note), fs.statSync(note).size, fs.statSync(note).isFile());
console.log(await Bun.embeddedFiles[0].text(), await Bun.file("/$bunfs/root/nope.txt").exists(), JSON.stringify(fs.readdirSync("/$bunfs/root")));
try { fs.readFileSync("/$bunfs/root/nope.txt"); } catch (e) { console.log(e.code, e.message); }
console.log((await (await fetch("file://" + note)).text()).length, (await new Response(Bun.file(dot)).bytes()).length, await new Response(Bun.file(dot).stream()).text());
const s = Bun.serve({ port: 0, fetch: () => new Response(Bun.file(note)) });
const r = await fetch(s.url);
console.log(JSON.stringify(await r.text()), r.headers.get("content-type"));
s.stop(true);
EOF
    "$PECHKA" build --compile $flag files.ts --outfile elsewhere/files >/dev/null || { echo "FAIL build files $flag"; exit 1; }
    check "files $flag" '["/$bunfs/root/note-H.txt","/$bunfs/root/data-H.bin","/$bunfs/root/dot-H.gif"]
[["data-H.bin",7,"application/octet-stream",true],["dot-H.gif",6,"image/gif",true],["note-H.txt",12,"text/plain;charset=utf-8",true]] true
Blob (7 bytes) {
  name: "data-H.bin",
  type: "application/octet-stream"
}
12 text/plain;charset=utf-8 note-H.txt "hello asset\n" true 12 12
{"k":1} "hello asset\n" true 12 true
{"k":1} false ["files","note-H.txt","data-H.bin","dot-H.gif"]
ENOENT ENOENT: no such file or directory, open '"'"'/$bunfs/root/nope.txt'"'"'
12 6 GIF89a
"hello asset\n" text/plain;charset=utf-8' "$(cd elsewhere && ./files 2>&1 | sed -E 's/-[0-9a-z]{8}\./-H./g')"

    port=$((20000 + RANDOM % 20000))
    (cd elsewhere && PORT=$port exec ../todo >/dev/null) &
    server=$!
    for _ in $(seq 50); do curl -s "localhost:$port/health" >/dev/null && break; sleep 0.05; done
    out=$(curl -s "localhost:$port/api/todos" -d '{"title":"a"}' | sed -E 's/"created":"[^"]*"/"created":T/'; echo
          curl -s -X PATCH "localhost:$port/api/todos/1" -d '{"done":true}' | sed -E 's/"created":"[^"]*"/"created":T/'; echo
          curl -s -o /dev/null -w '%{http_code}' -X DELETE "localhost:$port/api/todos/1"; echo
          curl -s "localhost:$port/api/todos")
    check "todo $flag" '{"id":1,"title":"a","done":false,"created":T}
{"id":1,"title":"a","done":true,"created":T}
204
[]' "$out"
    kill $server; wait $server 2>/dev/null
done
[ $fail -eq 0 ] && echo "compile: passed"
exit $fail
