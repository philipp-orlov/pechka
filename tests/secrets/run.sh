#!/bin/sh
# Bun.secrets against a keyring of its own: a D-Bus session and a GNOME Keyring that live for this test, in a home
# folder that is removed after it. The expected output is Bun 1.4.5's.
# usage: tests/secrets/run.sh path/to/pechka   (Linux; needs dbus-run-session and gnome-keyring-daemon)
RUNTIME=$(realpath "$1")
cd "$(dirname "$0")" || exit 1
HERE=$(pwd -P)
HOME=$(mktemp -d) || exit 1
trap 'rm -rf "$HOME"' EXIT
mkdir -m 700 "$HOME/run"
actual=$(env -u DBUS_SESSION_BUS_ADDRESS HOME="$HOME" XDG_DATA_HOME="$HOME/.local/share" XDG_RUNTIME_DIR="$HOME/run" \
    timeout 60 dbus-run-session -- sh -c "printf pechka | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1 & sleep 1; '$RUNTIME' '$HERE/roundtrip.mjs'" 2>&1
    echo "exit $?")
if [ "$actual" != "$(cat roundtrip.out)" ]; then
    echo "FAIL secrets"
    printf '%s\n' "$actual" | diff roundtrip.out - | head -40
    exit 1
fi
echo "secrets: passed"
