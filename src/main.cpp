// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// pechka: the command line. `pechka file [args]`, `pechka run file [args]`, `pechka -e code`, `pechka -p code`.
#if defined(__linux__)
#include <malloc.h>  // mallopt with glibc
#endif
#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#endif

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <memory>
#include <string>

#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"

namespace {

constexpr const char* kVersion = "1.0.26.1205";
constexpr const char* kBunVersion = "1.4.5";  ///< compat/BUN_VERSION: the Bun whose behavior pechka matches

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
                 "       pechka install            install the dependencies of package.json (also: add <pkg>, remove <pkg>)\n"
                 "       pechka init [-y]          a new project here: package.json, tsconfig.json, index.ts, then install\n"
                 "       pechka update | outdated  dependencies again within their ranges | what has newer versions\n"
                 "       pechka pm ls [--all] | bin | cache [rm]   the package manager's utilities\n"
                 "       pechka -e <code>     run the code\n"
                 "       pechka -p <code>     run the code and print its value\n\n"
                 "  -v, --version   print the version\n"
                 "  -h, --help      print this text\n\n"
                 "A link named bun (and bunx) makes pechka answer to Bun's name: `bun --version` gives the Bun version it matches.\n",
                 kVersion);
}

struct Job
{
    pechka::Runtime::Options options;
    int code = 0;
};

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
#if defined(__GLIBC__)
    ::mallopt(M_MMAP_THRESHOLD, 2 * 1024 * 1024);
    ::mallopt(M_TRIM_THRESHOLD, 4 * 1024 * 1024);
    ::mallopt(M_ARENA_MAX, 4);
#endif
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
    int i = 1;
    // A standalone executable (`pechka build --compile`) runs its program, and every argument is the program's. As in
    // Bun, BUN_BE_BUN=1 makes it the runtime again (a program that starts `process.execPath` as pechka).
    auto program = std::make_shared<pechka::standalone::Program>();
    const char* beRuntime = std::getenv("BUN_BE_BUN");
    if (!(beRuntime && *beRuntime && std::strcmp(beRuntime, "0") != 0) && pechka::standalone::read(pechka::os::exePath().c_str(), *program)) {
        job.options.argv.push_back(std::string(pechka::standalone::kRoot) + std::string(program->name));
        job.options.program = std::move(program);
        for (; i < argc; ++i)
            job.options.argv.push_back(argv[i]);
    } else {
        program.reset();
    }
    // Called as `bunx`: `pechka x`.
    if (!job.options.program && calledAs(argv[0], "bunx")) {
        job.options.command = "x";
        for (; i < argc; ++i)
            job.options.argv.push_back(argv[i]);
        i = argc;
    }
    for (; i < argc; ++i) {
        const char* a = argv[i];
        if (std::strcmp(a, "-v") == 0 || std::strcmp(a, "--version") == 0) {
            // Called as `bun` (a drop-in replacement: a link named bun), the Bun version it answers as; else its own.
            std::printf("%s\n", calledAs(argv[0], "bun") ? kBunVersion : kVersion);
            return 0;
        }
        if (std::strcmp(a, "-h") == 0 || std::strcmp(a, "--help") == 0) {
            usage(stdout);
            return 0;
        }
        if (std::strcmp(a, "-e") == 0 || std::strcmp(a, "--eval") == 0 || std::strcmp(a, "-p") == 0 ||
            std::strcmp(a, "--print") == 0) {
            if (i + 1 >= argc) {
                std::fprintf(stderr, "pechka: %s needs an argument\n", a);
                return 2;
            }
            job.options.printResult = a[1] == 'p' || std::strcmp(a, "--print") == 0;
            job.options.evalSource = argv[++i];
            ++i;
            break;
        }
        if (std::strcmp(a, "run") == 0 && i == 1)
            continue;
        static const char* const kCommands[][2] = {
            {"test", "test"}, {"build", "build"}, {"install", "install"}, {"i", "install"}, {"add", "add"}, {"a", "add"},
            {"remove", "remove"}, {"rm", "remove"}, {"x", "x"}, {"init", "init"}, {"outdated", "outdated"}, {"pm", "pm"},
            {"update", "update"},
        };
        const char* command = nullptr;
        for (const auto& c : kCommands)
            if (i == 1 && std::strcmp(a, c[0]) == 0)
                command = c[1];
        if (command) {
            // pechka test [filters...]: the runner (js/internal/test_runner.js) reads the rest; build: the bundler
            // (js/bun/build.js); install, add, remove: the package manager (js/internal/install.js).
            job.options.command = command;
            for (++i; i < argc; ++i)
                job.options.argv.push_back(argv[i]);
            break;
        }
        // What Bun.cron(path, schedule, title) writes in the crontab: run --cron-title=<title> --cron-period=<schedule> <file>.
        if (std::strncmp(a, "--cron-title=", 13) == 0 || std::strncmp(a, "--cron-period=", 14) == 0) {
            job.options.command = "cron";
            break;
        }
        if (a[0] == '-' && a[1] != '\0') {
            std::fprintf(stderr, "pechka: unknown option %s\n\n", a);
            usage(stderr);
            return 2;
        }
        break;
    }
    if (!job.options.program && job.options.evalSource.empty() && job.options.command.empty() && i >= argc) {
        usage(stderr);
        return 2;
    }
    for (; i < argc; ++i)
        job.options.argv.push_back(argv[i]);

    // JavaScript recursion is deep: a thread with a large stack (reserved, not committed) runs the program.
    if (!pechka::os::startThread(std::size_t(256) << 20, runJob, &job, true))
        runJob(&job);
    return job.code;
}
