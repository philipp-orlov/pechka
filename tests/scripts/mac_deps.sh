#!/bin/bash
# Builds the static zlib, zstd, brotli and libdeflate for the macOS build of pechka into build/macprefix.
set -e
# The builds are in build/ next to the folder of pechka's.
B="$(cd "$(dirname "$0")/../../.." && pwd)/build"
P="$B/macprefix"
mkdir -p "$B/macdeps" && cd "$B/macdeps"
test -d zlib || git clone -q --depth 1 -b v1.3.1 https://github.com/madler/zlib.git
test -d zstd || git clone -q --depth 1 -b v1.5.7 https://github.com/facebook/zstd.git
test -d brotli || git clone -q --depth 1 -b v1.1.0 https://github.com/google/brotli.git
test -d libdeflate || git clone -q --depth 1 -b v1.24 https://github.com/ebiggers/libdeflate.git
C="-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$P -DBUILD_SHARED_LIBS=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5"
cmake $C -S zlib -B b-zlib -DZLIB_BUILD_EXAMPLES=OFF > /dev/null
ninja -C b-zlib install > /dev/null
cmake $C -S zstd/build/cmake -B b-zstd -DZSTD_BUILD_PROGRAMS=OFF -DZSTD_BUILD_SHARED=OFF -DZSTD_BUILD_TESTS=OFF > /dev/null
ninja -C b-zstd install > /dev/null
cmake $C -S brotli -B b-brotli -DBROTLI_DISABLE_TESTS=ON > /dev/null
ninja -C b-brotli install > /dev/null
cmake $C -S libdeflate -B b-libdeflate -DLIBDEFLATE_BUILD_SHARED_LIB=OFF -DLIBDEFLATE_BUILD_GZIP=OFF > /dev/null
ninja -C b-libdeflate install > /dev/null
rm -f "$P"/lib/libz*.dylib
ls "$P/lib"
