#!/bin/sh
# Bun.WebView against a real browser: tests/webview/webview.mjs must print tests/webview/webview.out (Bun's output).
# usage: tests/webview/run.sh path/to/pechka
# The browser: BUN_CHROME_PATH, else Chrome, Chromium, Edge or Brave on PATH, else Playwright's chrome-headless-shell.
# Without one the test is skipped. PECHKA_WEBVIEW_NO_SANDBOX=1 starts the browser with --no-sandbox, for a machine
# where it cannot make its sandbox (unprivileged user namespaces switched off).
PECHKA=$(realpath "$1")
cd "$(dirname "$0")" || exit 1
chrome=$BUN_CHROME_PATH
if [ -z "$chrome" ]; then
    for name in google-chrome-stable google-chrome chromium-browser chromium brave-browser microsoft-edge chrome; do
        chrome=$(command -v "$name") && break
    done
fi
if [ -z "$chrome" ]; then
    chrome=$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell 2>/dev/null | tail -1)
fi
if [ -z "$chrome" ]; then
    echo "webview: skipped (no browser found; set BUN_CHROME_PATH)"
    exit 0
fi
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
if [ -n "$PECHKA_WEBVIEW_NO_SANDBOX" ]; then
    printf '#!/bin/sh\nexec "%s" --no-sandbox "$@"\n' "$chrome" > "$work/chrome"
    chmod +x "$work/chrome"
    chrome=$work/chrome
fi
actual=$(BUN_CHROME_PATH=$chrome timeout 120 "$PECHKA" webview.mjs 2>&1; echo "exit $?")
if [ "$actual" != "$(cat webview.out)" ]; then
    echo "FAIL webview"
    printf '%s\n' "$actual" | diff webview.out - | head -40
    exit 1
fi
echo "webview: passed"
