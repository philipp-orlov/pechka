#!/bin/sh
# Writes src/start_order.txt again: the functions and the module images that a start and small programs of each kind use, side by
# side in the program file, so that a start brings 1 MB of it into memory and not 8. Run it when much of the code has changed; what
# has another name since then is where the linker puts it. (Linux on arm64, with a build of pechka that is not stripped.)
# usage: run.sh PECHKA
set -eu
cd "$(dirname "$0")"
b=$(realpath "$1"); t=$(mktemp -d); trap 'rm -r "$t"' EXIT
cc -O2 -Wall firsts.c -o "$t/firsts"
readelf -sW "$b" | awk '$4 == "FUNC" && $7 != "UND" { print $2 }' | sort -u > "$t/all"
load=$(nm "$b" | awk '/ T _ZN6script7Context9loadImageE/ { print $1 }')
mkdir "$t/p" && cp programs/* "$t/p" && cd "$t/p"
n=0
trace() { n=$((n + 1)); timeout 60 "$t/firsts" "$t/$n.first" "$load" "$b" "$@" < "$t/all" > /dev/null; }
for f in [0-8]*; do trace "$f"; done
trace test 9some.test.ts
trace build 5files.ts --outfile=out.js
trace -e 1
cd - > /dev/null
python3 order.py "$b" "$t"/[0-9].first "$t"/[0-9][0-9].first > ../../../src/start_order.txt
wc -l ../../../src/start_order.txt
