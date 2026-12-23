#!/bin/sh
# Run every tests/js/*.js (and .cjs, .mjs, .ts, .jsx, .tsx) with pechka and compare its output with the .out file next to it.
# usage: tests/run_js_tests.sh path/to/pechka
# On Windows (Git Bash) a test whose output is another there has it in <name>.win32.out, on macOS in <name>.darwin.out.
PECHKA=$(realpath "$1")
cd "$(dirname "$0")/js" || exit 1
HERE=$(pwd -P)
# A folder of its own for the files the tests make, removed at the end.
# (Its path with no links in it, as a program sees its own folder: macOS keeps the temporary folders behind a link.)
TMPDIR=$(mktemp -d) || exit 1
TMPDIR=$(cd "$TMPDIR" && pwd -P)
export TMPDIR
# The tests see no extra certificates of the shell's (tls.getCACertificates('extra') is empty).
unset NODE_EXTRA_CA_CERTS
trap 'rm -rf "$TMPDIR"' EXIT
case "$(uname -s)" in
MINGW* | MSYS*)
    WIN=1
    # (pechka prints the folder of the tests as C:/x or C:\x, not as the shell's /c/x.)
    MIXED=$(cygpath -m "$HERE")
    BACK=$(cygpath -w "$HERE" | sed 's/\\/\\\\/g')
    ;;
*) WIN= ;;
esac
[ "$(uname -s)" = Darwin ] && MAC=1 || MAC=
fail=0
skip=0
n=0
for t in *.js *.cjs *.mjs *.ts *.jsx *.tsx; do
    [ -f "$t" ] || continue
    expected="${t%.*}.out"
    [ -f "$expected" ] || continue
    if [ -n "$WIN" ]; then
        [ -f "${t%.*}.win32.out" ] && expected="${t%.*}.win32.out"
        # (Bun.Terminal on Windows is a pseudo console, with no termios and no sh: bun_terminal_conpty.mjs tests it. Windows
        # has no crontab: Bun.cron uses its scheduler.)
        case "$t" in
        bun_terminal.mjs | cron_os.mjs)
            echo "SKIP $t (POSIX only)"
            skip=$((skip + 1))
            continue
            ;;
        esac
    elif [ "$t" = bun_terminal_conpty.mjs ]; then
        echo "SKIP $t (Windows only)"
        skip=$((skip + 1))
        continue
    fi
    [ -n "$MAC" ] && [ -f "${t%.*}.darwin.out" ] && expected="${t%.*}.darwin.out"
    n=$((n + 1))
    # (The folder of the tests is written as <tests> in the expected output: a stack trace holds it.)
    # (Its stdin is empty: a test that opens stdin ends, whatever the shell that runs the tests has there.)
    actual=$(timeout 60 "$PECHKA" "$t" </dev/null 2>&1; echo "exit $?")
    [ -n "$WIN" ] && actual=$(printf '%s\n' "$actual" | sed -e "s|$MIXED/|<tests>/|g" -e "s|$BACK\\\\|<tests>/|g")
    # (So is the platform in the line Bun ends a crash report with: the expected output holds for every machine.)
    actual=$(printf '%s\n' "$actual" | sed -e "s|$HERE/|<tests>/|g" -e 's/^\(Bun v[0-9.]*\) ([A-Za-z]* [a-z0-9]*)$/\1 (<platform>)/')
    if [ "$actual" != "$(cat "$expected")" ]; then
        echo "FAIL $t"
        printf '%s\n' "$actual" | diff "$expected" - | head -20
        fail=$((fail + 1))
    fi
done
# pechka test over tests/bun_test (timings left out; under an agent it would print the failures only).
n=$((n + 1))
actual=$(cd ../bun_test && env -u CLAUDECODE -u AGENT -u REPL_ID -u CI "$PECHKA" test </dev/null 2>&1 | sed -E -e 's/ \[[0-9.]+ms\]//' -e 's/^(pechka test) v[^ ]*/\1/' -e "s|$(cd ../bun_test && pwd)/|<tests>/|g"; echo "exit $?")
if [ "$actual" != "$(cat ../bun_test/expected.out)" ]; then
    echo "FAIL pechka test"
    printf '%s\n' "$actual" | diff ../bun_test/expected.out - | head -20
    fail=$((fail + 1))
fi
# An in-memory database left open at exit leaves no file.
n=$((n + 1))
if ls "$TMPDIR" | grep -q '^pechka-sqlite-[0-9]'; then
    echo "FAIL files of in-memory databases left in TMPDIR"
    fail=$((fail + 1))
fi
[ "$skip" -eq 0 ] || echo "$skip skipped"
echo "$((n - fail))/$n passed"
[ "$fail" -eq 0 ]
