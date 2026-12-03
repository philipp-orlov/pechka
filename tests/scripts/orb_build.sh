#!/bin/bash
# Run inside the OrbStack machine: builds pechka for Linux arm64 in ~/pls/<name> from the sources in <dir>.
# usage: orb_build.sh <name> <dir with pechka, libscript, libcore, libhttp, libsql, libnosql>
set -e
N="$1"; D="$2"
cmake -G Ninja -S "$D/pechka" -B "$HOME/pls/$N" -DCMAKE_BUILD_TYPE=Release \
  -DPECHKA_SCRIPT_DIR="$D/libscript" -DPECHKA_CORE_DIR="$D/libcore" -DPECHKA_HTTP_DIR="$D/libhttp" -DPECHKA_SQL_DIR="$D/libsql" -DPECHKA_NOSQL_DIR="$D/libnosql" > "$HOME/pls/$N.cfg.log" 2>&1 || { tail -20 "$HOME/pls/$N.cfg.log"; exit 1; }
ninja -C "$HOME/pls/$N" 2>&1 | grep -E "error|FAILED|warning: unused" | head -20
ls -la "$HOME/pls/$N/pechka"
