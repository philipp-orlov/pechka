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
