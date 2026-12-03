# Sourced by the win_*.sh scripts (Git Bash): the folders, and vc, which runs a command with the Visual Studio tools.
# The folder of pechka's is next to its libraries' folders; the builds are in build/ next to them.
P="$(cd "$(dirname "$0")/../.." && pwd)"
D="$(cd "$P/.." && pwd)"
B="$D/build"
# clang-cl and lld-link: an LLVM unpacked into build/llvm, else the one on PATH.
[ -d "$B/llvm/bin" ] && export PATH="$B/llvm/bin:$PATH"
vc() { cmd //c "$(cygpath -w "$P/tests/scripts/win_vc.cmd")" "$@"; }
