#!/bin/bash
# Configures the macOS release build of pechka in build/pechka-mac. Run mac_deps.sh one time before.
set -e
# The folder of pechka's is next to its libraries' folders; the builds are in build/ next to them.
P="$(cd "$(dirname "$0")/../.." && pwd)"
D="$(cd "$P/.." && pwd)"
B="$D/build"
cmake -G Ninja -S "$D/pechka" -B "$B/pechka-mac" -DCMAKE_BUILD_TYPE=Release \
  -DPECHKA_SCRIPT_DIR="$D/libscript" -DPECHKA_CORE_DIR="$D/libcore" -DPECHKA_HTTP_DIR="$D/libhttp" -DPECHKA_SQL_DIR="$D/libsql" -DPECHKA_NOSQL_DIR="$D/libnosql" \
  -DCMAKE_PREFIX_PATH="$B/macprefix;/opt/homebrew/opt/openssl@3" "$@"
