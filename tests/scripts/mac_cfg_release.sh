#!/bin/bash
# Configures the macOS release build of pechka in build/pechka-mac. Run mac_deps.sh one time before.
# The libraries are the git submodules in deps/: run "git submodule update --init" one time before.
set -e
# The builds are in build/ next to the folder of pechka's.
P="$(cd "$(dirname "$0")/../.." && pwd)"
D="$(cd "$P/.." && pwd)"
B="$D/build"
cmake -G Ninja -S "$P" -B "$B/pechka-mac" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH="$B/macprefix;/opt/homebrew/opt/openssl@3" "$@"
