// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What differs between the systems pechka runs on and more than one source needs: the threads with a large stack that
// run JavaScript, the path of the running executable, the end of the process, and on Windows the UTF-16 of its API.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace pechka {
namespace os {

/// Runs `fn(arg)` on a thread whose stack has `stackBytes` reserved (not committed). `join`: wait for it to end.
/// False when no thread could be made (the caller runs `fn` itself, or fails).
bool startThread(std::size_t stackBytes, void (*fn)(void*), void* arg, bool join);

/// Runs `fn(arg)` on this thread, on a stack with `stackBytes` reserved (not committed). (A thread for it starts on another
/// core, with cold caches: 0.4 ms of a start.) False where it cannot be done.
bool runOnStack(std::size_t stackBytes, void (*fn)(void*), void* arg);

/// The path of the running executable ("/proc/self/exe" where the system has it).
std::string exePath();

/// The cores this process may run on (taskset, a container's limit, an affinity mask): more threads than that only
/// take turns.
std::size_t usableCores();

/// Ends the process at once with `code`: no destructors, no atexit handlers (stdio is flushed first by the caller).
[[noreturn]] void quickExit(int code);

#if defined(_WIN32)
std::wstring widen(std::string_view utf8);
std::string narrow(std::wstring_view utf16);

// What the process natives read where the other systems have POSIX calls and /proc.
int parentProcessId();
std::uint64_t residentBytes();
/// The console's columns and rows behind `fd`; false when it is not a console.
bool terminalSize(int fd, int& columns, int& rows);
/// `signal` 0 asks whether the process exists; any other ends it, as Node does on Windows. 0 or an errno.
int killProcess(int pid, int signal);
struct Usage
{
    double userMicros = 0, systemMicros = 0, maxResidentKb = 0;
};
Usage usage();
struct Info
{
    std::string release, version, hostname;
    int cpus = 1;
    double totalBytes = 0, freeBytes = 0, uptimeSeconds = 0;
};
Info info();
#endif

}  // namespace os
}  // namespace pechka
