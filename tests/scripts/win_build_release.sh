#!/bin/bash
# Builds build/pechka-win64/pechka.exe. Run win_cfg_release.sh before the first build and after a change of a
# CMakeLists.txt.
set -e
. "$(dirname "$0")/win_env.sh"
vc ninja -C "$(cygpath -m "$B")/pechka-win64" "$@"
