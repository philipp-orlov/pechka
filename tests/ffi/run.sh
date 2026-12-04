#!/bin/sh
# Build tests/ffi/torture.c as a shared library and run torture.mjs against it; the expected output is Bun 1.4.5's.
# usage: tests/ffi/run.sh path/to/pechka   (needs a C compiler as cc)
RUNTIME=$(realpath "$1")
cd "$(dirname "$0")" || exit 1
case "$(uname -s)" in
Darwin) lib=libtorture.dylib ;;
*) lib=libtorture.so ;;
esac
cc -shared -fPIC -O1 -o "$lib" torture.c -lpthread || exit 1
actual=$(timeout 60 "$RUNTIME" torture.mjs 2>&1; echo "exit $?")
rm -f "$lib"
if [ "$actual" != "$(cat torture.out)" ]; then
    echo "FAIL torture"
    printf '%s\n' "$actual" | diff torture.out - | head -40
    exit 1
fi
echo "torture: passed"
