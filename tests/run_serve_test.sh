#!/bin/sh
# Bun.serve against curl: routes, params, methods, errors, stop. usage: tests/run_serve_test.sh path/to/pechka
P=$(realpath "$1")
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
cp "$(dirname "$0")/js/serve_routes.js" "$D/"
cd "$D" || exit 1
"$P" serve_routes.js port.txt > server.log 2>&1 &
for i in 1 2 3 4 5 6 7 8 9 10; do [ -s port.txt ] && break; sleep 0.1; done
PORT=$(cat port.txt)
out=""
for u in static users/42 api/x "dyn?a=1" throw nope; do
    out="$out$u: $(curl -s http://127.0.0.1:$PORT/$u)
"
done
out="${out}post: $(curl -s -X POST -d payload http://127.0.0.1:$PORT/api/y)
stop: $(curl -s http://127.0.0.1:$PORT/stop)
"
wait
expected='static: static hi
users/42: {"id":"42"}
api/x: api get
dyn?a=1: GET /dyn?a=1 IPv4
throw: handled: boom
nope: GET /nope IPv4
post: posted payload
stop: bye
'
if [ "$out" = "$expected" ] && grep -q "listening true" server.log; then echo "serve: passed"; exit 0; fi
echo "serve: FAILED"; printf '%s' "$out"; cat server.log; exit 1
