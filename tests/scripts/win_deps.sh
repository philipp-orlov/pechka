#!/bin/bash
# Builds the static zlib, zstd, brotli and libdeflate for the Windows build of pechka into build/winprefix-mt, with the
# C++ runtime linked in as pechka has it. Run it from Git Bash.
set -e
. "$(dirname "$0")/win_env.sh"
PREFIX="$(cygpath -m "$B")/winprefix-mt"
mkdir -p "$B/windeps" && cd "$B/windeps"
test -d zlib || git clone -q --depth 1 -b v1.3.1 https://github.com/madler/zlib.git
test -d zstd || git clone -q --depth 1 -b v1.5.7 https://github.com/facebook/zstd.git
test -d brotli || git clone -q --depth 1 -b v1.1.0 https://github.com/google/brotli.git
test -d libdeflate || git clone -q --depth 1 -b v1.24 https://github.com/ebiggers/libdeflate.git
C="-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$PREFIX -DBUILD_SHARED_LIBS=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"
vc cmake $C -S zlib -B b-zlib -DZLIB_BUILD_EXAMPLES=OFF > /dev/null
vc cmake --build b-zlib --target install > /dev/null
vc cmake $C -S zstd/build/cmake -B b-zstd -DZSTD_BUILD_PROGRAMS=OFF -DZSTD_BUILD_SHARED=OFF -DZSTD_BUILD_TESTS=OFF > /dev/null
vc cmake --build b-zstd --target install > /dev/null
vc cmake $C -S brotli -B b-brotli -DBROTLI_DISABLE_TESTS=ON > /dev/null
vc cmake --build b-brotli --target install > /dev/null
vc cmake $C -S libdeflate -B b-libdeflate -DLIBDEFLATE_BUILD_SHARED_LIB=OFF -DLIBDEFLATE_BUILD_GZIP=OFF > /dev/null
vc cmake --build b-libdeflate --target install > /dev/null
ls "$B/winprefix-mt/lib"
