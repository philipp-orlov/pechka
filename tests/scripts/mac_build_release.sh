#!/bin/bash
# Builds build/pechka-mac/pechka. Run mac_cfg_release.sh before the first build and after a change of a CMakeLists.txt.
set -e
B="$(cd "$(dirname "$0")/../../../build" && pwd)"
ninja -C "$B/pechka-mac"
