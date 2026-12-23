#!/bin/sh
# Bun.serve and node:http under load: requests per second, peak resident size and CPU time of each runtime.
# usage: bench/serve/run.sh path/to/pechka path/to/bun [connections] [server cpus] [load cpus]
# SERVERS="http_hello http_post": only these. NODE=path/to/node: the node:http servers with Node too.
# BODY=100: POST requests with a body of so many bytes, not GET. THREADS=1: the threads of the load generator (one for
# each connection without it).
# The server and the load generator run on separate cpus (taskset lists; the defaults suit a 20-core machine). macOS has
# no taskset and no peak of another process: there the size is the one at the end.
P=$(realpath "$1"); B=$(realpath "$2"); C=${3:-32}; SCPU=${4:-15-19}; LCPU=${5:-0-14}
on() { cpus=$1; shift; if command -v taskset > /dev/null; then exec taskset -c "$cpus" "$@"; else exec "$@"; fi; }
D=$(cd "$(dirname "$0")" && pwd)
LOAD=${LOAD:-$D/../../build/load}
[ -x "$LOAD" ] || c++ -O2 -pthread -o "$LOAD" "$D/../load.cpp" || exit 1
port=3700
printf '%-10s %-8s %12s %8s %10s\n' server runtime requests/s MB cpu_s
for s in ${SERVERS:-hello json static http_hello http_json http_write http_body http_post}; do
    for r in pechka bun node; do
        case $r in pechka) bin=$P ;; bun) bin=$B ;; node) bin=$NODE; case $s in http_*) ;; *) continue ;; esac ;; esac
        [ -n "$bin" ] || continue
        port=$((port + 1))
        (export PORT=$port; on "$SCPU" "$bin" "$D/$s.mjs") &
        pid=$!
        sleep 0.6
        out=$(on "$LCPU" "$LOAD" $port / "$C" 3 "${BODY:-0}" $THREADS)
        if [ -d /proc/$pid ]; then
            rss=$(awk '/VmHWM/ { print int($2 / 1024) }' /proc/$pid/status)
            cpu=$(awk '{ printf "%.1f", ($14 + $15) / 100 }' /proc/$pid/stat)
        else
            rss=$(ps -o rss= -p $pid | awk '{ print int($1 / 1024) }')
            cpu=$(ps -o time= -p $pid | awk -F: '{ printf "%.1f", $1 * 60 + $2 }')
        fi
        kill $pid; wait $pid 2>/dev/null
        printf '%-10s %-8s %12s %8s %10s\n' $s $r "${out%% *}" "$rss" "$cpu"
    done
done
