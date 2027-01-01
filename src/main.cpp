// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// pechka: the command line. `pechka file [args]`, `pechka run file [args]`, `pechka -e code`, `pechka -p code`.
#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <memory>
#include <string>
#include <vector>

#include "json/json.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "script/typecheck.hpp"
#include "sys/fs.hpp"
#include "sys/proc.hpp"

namespace {

constexpr const char* kVersion = "1.0.26.1205";
constexpr const char* kBunVersion = "1.5.0";  ///< compat/BUN_VERSION: the Bun whose behavior pechka matches

/// Whether the program was started under the name `name` (the last part of argv[0]; on Windows also `name.exe`).
bool calledAs(const char* argv0, const char* name)
{
    const char* slash = std::strrchr(argv0, '/');
#if defined(_WIN32)
    if (const char* back = std::strrchr(argv0, '\\'); back && (!slash || back > slash))
        slash = back;
    const char* last = slash ? slash + 1 : argv0;
    return _stricmp(last, name) == 0 || _stricmp(last, (std::string(name) + ".exe").c_str()) == 0;
#else
    return std::strcmp(slash ? slash + 1 : argv0, name) == 0;
#endif
}

void usage(std::FILE* out)
{
    std::fprintf(out,
                 "pechka %s: a drop-in replacement for Bun (runtime, package manager, test runner, bundler)\n\n"
                 "usage: pechka [options] <file> [args...]\n"
                 "       pechka run <file or script> [args...]   a file, or a script of package.json\n"
                 "       pechka x <package> [args...]   run a package's binary (as bunx; installed into the cache when missing)\n"
                 "       pechka test [filters...]  run *.test.{js,ts} files with bun:test\n"
                 "       pechka build <entry...>   bundle the entry points (--outdir, --outfile, --minify, --target, --format)\n"
                 "       pechka build --compile <entry> --outfile <file>   make a standalone executable (--no-bytecode)\n"
                 "       pechka check [files...]   type check the project as tsc does, or these files (check --help: its flags)\n"
                 "       pechka --check <file>     type check first, then run (also: test --check, build --check)\n"
                 "       pechka --watch <file>     run it again when a file that it loads changes (also: --watch --check, test --watch)\n"
                 "       pechka install            install the dependencies of package.json (also: add <pkg>, remove <pkg>)\n"
                 "       pechka init [-y]          a new project here: package.json, tsconfig.json, index.ts, then install\n"
                 "       pechka update | outdated  dependencies again within their ranges | what has newer versions\n"
                 "       pechka why <package>      which packages need it | link, unlink: use a local package in other projects\n"
                 "       pechka pm ls [--all] | bin | cache [rm] | pack | version | pkg   the package manager's utilities\n"
                 "       pechka -e <code>     run the code\n"
                 "       pechka -p <code>     run the code and print its value\n"
                 "       pechka -             run the code from standard input\n"
                 "       pechka repl | exec <script>   a prompt that runs code | a script of Bun's shell\n\n"
                 "options of a run, as Bun has them (also in BUN_OPTIONS and bunfig.toml):\n"
                 "  -r, --preload <module>   --cwd <dir>   --env-file <file>   --no-env-file   -c, --config=<file>\n"
                 "  -d, --define K:V   --drop <name>   -l, --loader .ext:name   --conditions <name>   --title <text>\n"
                 "  scripts: --silent   --if-present   -b, --bun   --shell=<bun|system>   -F, --filter <pattern>   --workspaces\n"
                 "           --parallel   --sequential   --no-exit-on-error\n"
                 "  and the others of `bun --help`; --inspect, --cpu-prof and --heap-prof are not made yet\n\n"
                 "  -v, --version   print the version\n"
                 "  -h, --help      print this text\n\n"
                 "A link named bun (and bunx) makes pechka answer to Bun's name: `bun --version` gives the Bun version it matches.\n",
                 kVersion);
}

/// The options that js/internal/options.js puts to work. `scope`: 'a' with every command, 't' with `pechka test` too,
/// 'r' only to run a file or a script (a command has an own option of that name, or no use for it).
struct Option
{
    const char* name;
    bool value;  ///< `--name=value` or `--name value`
    char scope;
};
constexpr Option kOptions[] = {
    {"--cwd", true, 'a'}, {"--env-file", true, 'a'}, {"--no-env-file", false, 'a'},
    {"--define", true, 't'}, {"--drop", true, 't'}, {"--feature", true, 't'}, {"--loader", true, 't'}, {"--no-macros", false, 't'},
    {"--conditions", true, 't'}, {"--main-fields", true, 't'}, {"--extension-order", true, 't'}, {"--tsconfig-override", true, 't'},
    {"--preserve-symlinks", false, 't'}, {"--preserve-symlinks-main", false, 't'}, {"--jsx-factory", true, 't'},
    {"--jsx-fragment", true, 't'}, {"--jsx-import-source", true, 't'}, {"--jsx-runtime", true, 't'}, {"--jsx-side-effects", false, 't'},
    {"--ignore-dce-annotations", false, 't'}, {"--title", true, 't'}, {"--console-depth", true, 't'}, {"--expose-gc", false, 't'},
    {"--port", true, 't'}, {"--user-agent", true, 't'}, {"--max-http-header-size", true, 't'}, {"--dns-result-order", true, 't'},
    {"--tls-min-v1.0", false, 't'}, {"--tls-min-v1.1", false, 't'}, {"--tls-min-v1.2", false, 't'}, {"--tls-min-v1.3", false, 't'},
    {"--tls-max-v1.2", false, 't'}, {"--tls-max-v1.3", false, 't'}, {"--no-addons", false, 't'}, {"--no-ffi-cc", false, 't'},
    {"--no-deprecation", false, 't'}, {"--throw-deprecation", false, 't'}, {"--no-warnings", false, 't'}, {"--trace-warnings", false, 't'},
    {"--trace-deprecation", false, 't'}, {"--pending-deprecation", false, 't'}, {"--redirect-warnings", true, 't'},
    {"--disable-warning", true, 't'}, {"--unhandled-rejections", true, 't'}, {"--zero-fill-buffers", false, 't'},
    {"--insecure-http-parser", false, 't'}, {"--fetch-preconnect", true, 't'}, {"--experimental-http2-fetch", false, 't'},
    {"--experimental-http3-fetch", false, 't'}, {"--experimental-stream-iter", false, 't'}, {"--use-system-ca", false, 't'},
    {"--use-openssl-ca", false, 't'}, {"--use-bundled-ca", false, 't'}, {"--redis-preconnect", false, 't'}, {"--sql-preconnect", false, 't'},
    {"--install", true, 't'}, {"--no-orphans", false, 't'}, {"--cpu-prof", false, 't'}, {"--cpu-prof-name", true, 't'},
    {"--cpu-prof-dir", true, 't'}, {"--cpu-prof-md", false, 't'}, {"--cpu-prof-interval", true, 't'}, {"--heap-prof", false, 't'},
    {"--heap-prof-name", true, 't'}, {"--heap-prof-dir", true, 't'}, {"--heap-prof-md", false, 't'}, {"--heap-prof-interval", true, 't'},
    {"--inspect", false, 't'}, {"--inspect-wait", false, 't'}, {"--inspect-brk", false, 't'}, {"--watch-kill-signal", true, 't'},
    {"--config", false, 'r'}, {"--preload", true, 'r'}, {"--silent", false, 'r'}, {"--if-present", false, 'r'}, {"--bun", false, 'r'},
    {"--filter", true, 'r'}, {"--workspaces", false, 'r'}, {"--parallel", false, 'r'}, {"--sequential", false, 'r'},
    {"--no-exit-on-error", false, 'r'}, {"--elide-lines", true, 'r'}, {"--shell", true, 'r'}, {"--smol", false, 'r'},
    {"--no-install", false, 'r'}, {"-i", false, 'r'}, {"--prefer-offline", false, 'r'}, {"--prefer-latest", false, 'r'},
};
/// The Node version that process.version gives (js/internal/process.js).
constexpr const char* kNodeVersion = "v26.12.1";
constexpr const char* kOtherNames[][2] = {
    {"-r", "--preload"}, {"--require", "--preload"}, {"--import", "--preload"}, {"-d", "--define"}, {"-l", "--loader"},
    {"-F", "--filter"}, {"-b", "--bun"}, {"-c", "--config"},
};

/// Whether `args[i]` is an option of the table that `scope` has (all of them in 'r'): then it goes to `options`, and `i`
/// is at the last argument it takes. Ends the process when its value is missing.
bool takeOption(const std::vector<std::string>& args, std::size_t& i, char scope, pechka::Runtime::Options& options)
{
    const std::string& arg = args[i];
    if (arg.size() < 2 || arg[0] != '-')
        return false;
    std::string name = arg, value;
    bool inlined = false;
    if (const std::size_t eq = arg.find('='); eq != std::string::npos) {
        name = arg.substr(0, eq);
        value = arg.substr(eq + 1);
        inlined = true;
    } else if (arg[1] != '-' && arg.size() > 2) {
        name = arg.substr(0, 2);  // -r./file.js
        value = arg.substr(2);
        inlined = true;
    }
    for (const auto& other : kOtherNames)
        if (name == other[0]) {
            name = other[1];
            break;
        }
    for (const Option& o : kOptions) {
        if (name != o.name)
            continue;
        if (scope != 'r' && o.scope != 'a' && o.scope != scope)
            return false;
        options.execArgv.push_back(arg);
        if (o.value && !inlined) {
            if (i + 1 >= args.size()) {
                std::fprintf(stderr, "error: The argument '%s' requires a value but none was supplied.\n", arg.c_str());
                std::exit(1);
            }
            value = args[++i];
            options.execArgv.push_back(value);
        }
        options.runOptions.push_back(std::move(name));
        options.runOptions.push_back(std::move(value));
        return true;
    }
    return false;
}

/// The arguments with those of the environment variable BUN_OPTIONS in front: words, with quotes as a shell has them.
std::vector<std::string> arguments(int argc, char** argv)
{
    std::vector<std::string> out;
    if (const char* p = std::getenv("BUN_OPTIONS")) {
        std::string word;
        bool any = false;
        char quote = 0;
        for (; *p; ++p) {
            if (quote ? *p == quote : *p == '"' || *p == '\'') {
                quote = quote ? 0 : *p;
                any = true;
            } else if (*p == '\\' && p[1] && quote != '\'') {
                word += *++p;
                any = true;
            } else if (!quote && std::isspace(static_cast<unsigned char>(*p))) {
                if (any)
                    out.push_back(std::move(word));
                word.clear();
                any = false;
            } else {
                word += *p;
                any = true;
            }
        }
        if (any)
            out.push_back(std::move(word));
    }
    out.insert(out.end(), argv + 1, argv + argc);
    return out;
}

struct Job
{
    pechka::Runtime::Options options;
    int code = 0;
};

/// Whether any startup config / env file exists in the current directory (matches js/internal/bootstrap.js kStartFiles).
bool hasAnyStartFile() noexcept
{
    static constexpr const char* kStartFiles[] = {
        "bunfig.toml", ".env", ".env.local",
        ".env.development", ".env.development.local",
        ".env.production", ".env.production.local",
        ".env.test", ".env.test.local",
    };
    sys::fs::Stat st;
    for (const char* f : kStartFiles)
        if (sys::fs::stat(f, st) == 0 && st.isFile())
            return true;
    return false;
}

/// Whether the nearest package.json from cwd upward defines a string "scripts"."check" entry.
bool hasPackageCheckScript()
{
    std::string dir;
    if (sys::fs::realPath(".", dir) != 0 || dir.empty())
        return false;
    for (;;) {
        const std::string file = dir + (dir.back() == '/' || dir.back() == '\\' ? "package.json" : "/package.json");
        std::string text;
        if (sys::fs::readFile(file.c_str(), text) == 0) {
            json::Json root;
            std::string err;
            if (!json::Json::parse(text, root, err) || !root.isObject())
                return false;
            const json::Json* scripts = root.find("scripts");
            if (!scripts || !scripts->isObject())
                return false;
            const json::Json* check = scripts->find("check");
            return check && check->isString();
        }
        const std::size_t slash = dir.find_last_of("/\\");
        if (slash == std::string::npos || slash == 0)
            break;
#if defined(_WIN32)
        if (slash == 2 && dir[1] == ':')
            break;
#endif
        dir.resize(slash);
    }
    return false;
}

/// Direct C++ dispatch for `pechka check` (avoids booting pechka::Runtime and script::Context when no package script or
/// start file applies). Returns false if the caller should fall back to the JS Runtime path.
bool tryRunCheckDirect(Job& job, const char* argv0)
{
    if (job.options.command != "check" || job.options.watch || !job.options.runOptions.empty())
        return false;
    if (hasAnyStartFile())
        return false;
    bool noScript = false, help = false;
    std::vector<std::string> own;
    own.reserve(job.options.argv.size());
    for (std::size_t idx = 1; idx < job.options.argv.size(); ++idx) {
        const std::string& a = job.options.argv[idx];
        if (a == "--no-script") {
            noScript = true;
            continue;
        }
        if (a == "-h" || a == "--help")
            help = true;
        own.push_back(a);
    }
    if (!noScript && !help && !std::getenv("PECHKA_IN_CHECK_SCRIPT") && hasPackageCheckScript())
        return false;
    script::TypeCheckHost host;
    host.commandName = calledAs(argv0, "bun") || calledAs(argv0, "bunx") ? "bun" : "pechka";
    host.version = std::string(kVersion) + " 7.1.2";
#if defined(_WIN32)
    host.terminal = ::_isatty(1) != 0;
#else
    host.terminal = ::isatty(1) != 0;
#endif
    const char* forceColor = std::getenv("FORCE_COLOR");
    const char* noColor = std::getenv("NO_COLOR");
    host.colors = forceColor ? std::strcmp(forceColor, "0") != 0 : (host.terminal && !noColor);
    host.runtimeProgram = pechka::os::exePath();
    host.threads = unsigned(pechka::os::usableCores());
    host.processEnds = true;
    job.code = script::typeCheckCommand(own, host);
    return true;
}

void runJob(void* p)
{
    Job& job = *static_cast<Job*>(p);
    try {
        pechka::Runtime rt(job.options);
        job.code = rt.run();
        // The loop is empty, so every write went out. Tearing the heap down object by object takes milliseconds the
        // program does not need (as Bun, the process ends at once). PECHKA_FULL_EXIT=1 keeps the teardown, for leak
        // checks.
        const char* full = std::getenv("PECHKA_FULL_EXIT");
        if (!full || std::strcmp(full, "1") != 0) {
            std::fflush(nullptr);
            pechka::os::quickExit(job.code);
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "pechka: %s\n", e.what());
        job.code = 1;
    }
}

/// The C++ side's allocator (the libraries' buffers and tables) with fixed limits. glibc raises its limit for a block
/// of its own mapping each time a large block is freed, up to 32 MiB; from then on large temporary buffers come from
/// a thread's heap, whose freed pages stay resident (95 MiB after decoding large buffers, with 3 MiB in use). With a
/// fixed limit every block of 2 MiB or more has a mapping of its own, which goes back to the OS when the block is
/// freed. A smaller limit costs speed: a block read into and freed 1,000 times is mapped 1,000 times.
/// glibc also gives each thread that allocates an arena of its own (up to eight per core): a worker's arena keeps what
/// its engine's compiler freed, up to the trim limit, for as long as the worker lives. Four arenas in all: 8 workers peak
/// at 71 MB instead of 75 MB, with no measurable cost in time (the engines allocate from their own pools).
void fixAllocatorLimits()
{
    sys::tuneAllocator({4, 2 * 1024 * 1024, 4 * 1024 * 1024});
}

}  // namespace

int main(int argc, char** argv)
{
#if defined(_WIN32)
    // The manifest (pechka.manifest) makes UTF-8 the process's code page: argv, getenv and the C runtime's paths are
    // UTF-8. The console too, and stdio in binary mode: a "\n" written is a "\n", as on the other systems and in Bun.
    ::SetConsoleOutputCP(CP_UTF8);
    for (int fd = 0; fd < 3; ++fd)
        ::_setmode(fd, _O_BINARY);
    // A bad descriptor is an error the call returns (EBADF), as in libuv, not the end of the process.
    ::_set_invalid_parameter_handler([](const wchar_t*, const wchar_t*, const wchar_t*, unsigned, uintptr_t) {});
#endif
    fixAllocatorLimits();
    Job job;
    job.options.argv.push_back(argv[0]);
    job.options.commandLine.assign(argv + 1, argv + argc);
    std::vector<std::string> args;
    std::size_t i = 0;
    bool run = calledAs(argv[0], "node");  // `run` was given: no command follows (`node` has none)
    // As in Bun, the first argument that does not start with "-" says whether there is a command: the value of an option
    // may be it (`--filter pkg build` runs the script "build").
    bool words = false;
    // A standalone executable (`pechka build --compile`) runs its program, and every argument is the program's. As in
    // Bun, BUN_BE_BUN=1 makes it the runtime again (a program that starts `process.execPath` as pechka).
    auto program = std::make_shared<pechka::standalone::Program>();
    const char* beRuntime = std::getenv("BUN_BE_BUN");
    if (!(beRuntime && *beRuntime && std::strcmp(beRuntime, "0") != 0) && pechka::standalone::read(pechka::os::exePath().c_str(), *program)) {
        job.options.argv.push_back(std::string(pechka::standalone::kRoot) + std::string(program->name));
        job.options.program = std::move(program);
        job.options.argv.insert(job.options.argv.end(), argv + 1, argv + argc);
    } else {
        program.reset();
        args = arguments(argc, argv);
    }
    // Called as `bunx`: `pechka x`.
    if (!job.options.program && calledAs(argv[0], "bunx")) {
        job.options.command = "x";
        job.options.argv.insert(job.options.argv.end(), args.begin(), args.end());
        i = args.size();
    }
    for (; i < args.size(); ++i) {
        const char* a = args[i].c_str();
        if (std::strcmp(a, "-v") == 0 || std::strcmp(a, "--version") == 0) {
            // Called as `bun` (a drop-in replacement: a link named bun), the Bun version it answers as; else its own.
            // As `node` (the link that --bun makes for scripts), the Node version.
            std::printf("%s\n", calledAs(argv[0], "node") ? kNodeVersion : calledAs(argv[0], "bun") ? kBunVersion : kVersion);
            return 0;
        }
        if (std::strcmp(a, "--revision") == 0) {
            std::printf("%s+pechka-%s\n", kBunVersion, kVersion);
            return 0;
        }
        if (std::strcmp(a, "-h") == 0 || std::strcmp(a, "--help") == 0) {
            usage(stdout);
            return 0;
        }
        const bool eval = std::strcmp(a, "-e") == 0 || std::strcmp(a, "--eval") == 0 || std::strncmp(a, "--eval=", 7) == 0;
        if (eval || std::strcmp(a, "-p") == 0 || std::strcmp(a, "--print") == 0 || std::strncmp(a, "--print=", 8) == 0) {
            job.options.printResult = !eval;
            job.options.execArgv.push_back(a);
            if (const char* inlined = std::strchr(a, '=')) {
                job.options.evalSource = inlined + 1;
            } else if (i + 1 < args.size()) {
                job.options.evalSource = args[++i];
                job.options.execArgv.push_back(args[i]);
            } else {
                std::fprintf(stderr, "pechka: %s needs an argument\n", a);
                return 2;
            }
            ++i;
            break;
        }
        if (std::strcmp(a, "run") == 0 && !run) {
            run = true;
            continue;
        }
        if (std::strcmp(a, "-") == 0) {
            job.options.evalName = "[stdin]";
            char buffer[65536];
            for (std::size_t n; (n = std::fread(buffer, 1, sizeof buffer, stdin)) > 0;)
                job.options.evalSource.append(buffer, n);
            if (job.options.evalSource.empty())
                return 0;
            ++i;
            break;
        }
        static const char* const kCommands[][2] = {
            {"test", "test"}, {"build", "build"}, {"install", "install"}, {"i", "install"}, {"add", "add"}, {"a", "add"},
            {"remove", "remove"}, {"rm", "remove"}, {"x", "x"}, {"init", "init"}, {"outdated", "outdated"}, {"pm", "pm"},
            {"update", "update"}, {"why", "why"}, {"link", "link"}, {"unlink", "unlink"}, {"check", "check"}, {"repl", "repl"}, {"exec", "exec"}, {"--interactive", "repl"},
        };
        const char* command = nullptr;
        for (const auto& c : kCommands)
            if (!run && !words && std::strcmp(a, c[0]) == 0)
                command = c[1];
        if (command) {
            // pechka test [filters...]: the runner (js/internal/test_runner.js) reads the rest; build: the bundler
            // (js/bun/build.js); install, add, remove: the package manager (js/internal/install.js).
            job.options.command = command;
            // The options before the command are its own too. `x` and `exec` leave what follows to the program they start.
            const bool leaves = std::strcmp(command, "x") == 0 || std::strcmp(command, "exec") == 0;
            const char scope = std::strcmp(command, "test") == 0 ? 't' : 'a';
            const std::size_t before = i;
            args.erase(args.begin() + std::ptrdiff_t(i));
            job.options.runOptions.clear();
            job.options.execArgv.clear();
            for (std::size_t k = 0; k < args.size(); ++k)
                if ((leaves && k >= before) || !takeOption(args, k, scope, job.options))
                    job.options.argv.push_back(args[k]);
            i = args.size();
            break;
        }
        if (std::strcmp(a, "--check") == 0) {
            job.options.check = true;
            continue;
        }
        if (std::strcmp(a, "--runExternalCode") == 0) {
            job.options.checkRunsExternalCode = true;
            continue;
        }
        if (std::strcmp(a, "--disallow-code-generation-from-strings") == 0 ||
            std::strcmp(a, "--disallow-code-generation-from-strings=strict") == 0) {
            job.options.refuseStrings = std::strchr(a, '=') ? 2 : 1;
            job.options.execArgv.push_back(a);
            continue;
        }
        if (std::strcmp(a, "--watch") == 0 || std::strcmp(a, "--hot") == 0 || std::strcmp(a, "--no-clear-screen") == 0) {
            job.options.watch = job.options.watch || a[2] != 'n';
            continue;
        }
        // What Bun.cron(path, schedule, title) writes in the crontab: run --cron-title=<title> --cron-period=<schedule> <file>.
        if (std::strncmp(a, "--cron-title=", 13) == 0 || std::strncmp(a, "--cron-period=", 14) == 0) {
            job.options.command = "cron";
            break;
        }
        const std::size_t at = i;
        if (takeOption(args, i, 'r', job.options)) {
            words = words || i != at;
            continue;
        }
        // (As in Bun: an option that is not known changes nothing. process.execArgv has it.)
        if (a[0] == '-') {
            job.options.execArgv.push_back(a);
            continue;
        }
        break;
    }
    const bool something = job.options.program || !job.options.evalSource.empty() || !job.options.command.empty();
    if (!something && i >= args.size()) {
        usage(stderr);
        return 2;
    }
    for (; i < args.size(); ++i)
        job.options.argv.push_back(args[i]);

    // Fast path for `pechka check`: run script::typeCheckCommand directly without booting pechka::Runtime.
    if (job.options.command == "check" && !job.options.watch && job.options.runOptions.empty()) {
        struct DirectCheck
        {
            Job* job;
            const char* argv0;
            bool ran = false;
        } dc{&job, argv[0]};
        const auto run = [](void* p) {
            auto& d = *static_cast<DirectCheck*>(p);
            try {
                d.ran = tryRunCheckDirect(*d.job, d.argv0);
            } catch (const std::exception& e) {
                std::fprintf(stderr, "pechka: %s\n", e.what());
                d.job->code = 1;
                d.ran = true;
            }
        };
#if defined(_WIN32)
        run(&dc);
#else
        if (!pechka::os::runOnStack(std::size_t(64) << 20, run, &dc))
            run(&dc);
#endif
        if (dc.ran) {
            const char* full = std::getenv("PECHKA_FULL_EXIT");
            if (!full || std::strcmp(full, "1") != 0) {
                std::fflush(nullptr);
                pechka::os::quickExit(job.code);
            }
            return job.code;
        }
    }

    // JavaScript recursion is deep: the program runs on a large stack (reserved, not committed). On Windows it is the main
    // thread's own (CMakeLists.txt: /STACK).
#if defined(_WIN32)
    runJob(&job);
#else
    if (!pechka::os::runOnStack(std::size_t(256) << 20, runJob, &job) &&
        !pechka::os::startThread(std::size_t(256) << 20, runJob, &job, true))
        runJob(&job);
#endif
    return job.code;
}
