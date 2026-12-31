// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "pechka/rt/os.hpp"

#if defined(_WIN32)
#include <windows.h>
#include <io.h>
#include <process.h>
#include <psapi.h>
#include <stdlib.h>

#include <cerrno>
#else
#include <pthread.h>
#include <sched.h>
#include <unistd.h>
#if defined(__GLIBC__)
#include <sys/mman.h>
#include <ucontext.h>
#endif
#if defined(__APPLE__)
#include <mach-o/dyld.h>

#include <climits>
#include <cstdlib>
#endif
#endif

#include <algorithm>
#include <thread>

#include "script/context.hpp"
#include "wasm/wasm.hpp"

namespace pechka {
namespace os {

#if defined(_WIN32)

namespace {

struct Start
{
    void (*fn)(void*);
    void* arg;
};

unsigned __stdcall threadMain(void* p)
{
    const Start s = *static_cast<Start*>(p);
    delete static_cast<Start*>(p);
    s.fn(s.arg);
    return 0;
}

}  // namespace

bool startThread(std::size_t stackBytes, void (*fn)(void*), void* arg, bool join)
{
    auto* s = new Start{fn, arg};
    const uintptr_t h = ::_beginthreadex(nullptr, unsigned(stackBytes), threadMain, s, STACK_SIZE_PARAM_IS_A_RESERVATION, nullptr);
    if (!h) {
        delete s;
        return false;
    }
    if (join)
        ::WaitForSingleObject(HANDLE(h), INFINITE);
    ::CloseHandle(HANDLE(h));
    return true;
}

bool runOnStack(std::size_t, void (*)(void*), void*) { return false; }

std::string exePath()
{
    std::wstring path(MAX_PATH, L'\0');
    for (;;) {
        const DWORD n = ::GetModuleFileNameW(nullptr, path.data(), DWORD(path.size()));
        if (n < path.size()) {
            path.resize(n);
            return narrow(path);
        }
        path.resize(path.size() * 2);
    }
}

void quickExit(int code) { ::_exit(code); }

std::size_t usableCores()
{
    DWORD_PTR process = 0, system = 0;
    if (::GetProcessAffinityMask(::GetCurrentProcess(), &process, &system) && process)
        return std::size_t(__builtin_popcountll(process));
    return std::max(1u, std::thread::hardware_concurrency());
}

int parentProcessId()
{
    // The process's own record (ntdll): microseconds. A snapshot of all processes (Toolhelp) took 7 ms of each start.
    struct Basic
    {
        void* exitStatus;
        void* peb;
        ULONG_PTR affinity;
        ULONG_PTR priority;
        ULONG_PTR id;
        ULONG_PTR parent;
    } basic{};
    using Query = LONG(WINAPI*)(HANDLE, int, void*, ULONG, ULONG*);
    static const auto query = reinterpret_cast<Query>(
        reinterpret_cast<void*>(::GetProcAddress(::GetModuleHandleW(L"ntdll.dll"), "NtQueryInformationProcess")));
    if (!query || query(::GetCurrentProcess(), 0 /*ProcessBasicInformation*/, &basic, sizeof basic, nullptr) < 0)
        return 0;
    return int(basic.parent);
}

std::uint64_t residentBytes()
{
    PROCESS_MEMORY_COUNTERS c{};
    return ::GetProcessMemoryInfo(::GetCurrentProcess(), &c, sizeof c) ? std::uint64_t(c.WorkingSetSize) : 0;
}

bool terminalSize(int fd, int& columns, int& rows)
{
    CONSOLE_SCREEN_BUFFER_INFO b;
    if (!::GetConsoleScreenBufferInfo(HANDLE(::_get_osfhandle(fd)), &b))
        return false;
    columns = b.srWindow.Right - b.srWindow.Left + 1;
    rows = b.srWindow.Bottom - b.srWindow.Top + 1;
    return true;
}

int killProcess(int pid, int signal)
{
    const HANDLE h = ::OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, DWORD(pid));
    if (!h)
        return ::GetLastError() == ERROR_INVALID_PARAMETER ? ESRCH : EPERM;
    int result = 0;
    DWORD code = 0;
    if (::GetExitCodeProcess(h, &code) && code != STILL_ACTIVE)
        result = ESRCH;
    else if (signal != 0 && !::TerminateProcess(h, 1))
        result = EPERM;
    ::CloseHandle(h);
    return result;
}

Usage usage()
{
    Usage u;
    FILETIME created, exited, kernel, user;
    if (::GetProcessTimes(::GetCurrentProcess(), &created, &exited, &kernel, &user)) {
        const auto micros = [](const FILETIME& t) {
            return double((std::uint64_t(t.dwHighDateTime) << 32) | t.dwLowDateTime) / 10.0;
        };
        u.userMicros = micros(user);
        u.systemMicros = micros(kernel);
    }
    PROCESS_MEMORY_COUNTERS c{};
    if (::GetProcessMemoryInfo(::GetCurrentProcess(), &c, sizeof c))
        u.maxResidentKb = double(c.PeakWorkingSetSize) / 1024.0;
    return u;
}

Info info()
{
    Info i;
    // The version as the system reports it, not as the compatibility layer would (RtlGetVersion, as libuv).
    using RtlGetVersion = LONG(WINAPI*)(OSVERSIONINFOW*);
    OSVERSIONINFOW v{};
    v.dwOSVersionInfoSize = sizeof v;
    if (const auto get = reinterpret_cast<RtlGetVersion>(::GetProcAddress(::GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion")))
        get(&v);
    i.release = std::to_string(v.dwMajorVersion) + "." + std::to_string(v.dwMinorVersion) + "." + std::to_string(v.dwBuildNumber);
    i.version = v.dwMajorVersion >= 10 && v.dwBuildNumber >= 22000 ? "Windows 11" : "Windows " + std::to_string(v.dwMajorVersion);
    wchar_t host[256];
    DWORD hostLength = 256;
    if (::GetComputerNameExW(ComputerNameDnsHostname, host, &hostLength))
        i.hostname = narrow(std::wstring_view(host, hostLength));
    i.cpus = int(::GetActiveProcessorCount(ALL_PROCESSOR_GROUPS));
    MEMORYSTATUSEX m{};
    m.dwLength = sizeof m;
    if (::GlobalMemoryStatusEx(&m)) {
        i.totalBytes = double(m.ullTotalPhys);
        i.freeBytes = double(m.ullAvailPhys);
    }
    i.uptimeSeconds = double(::GetTickCount64()) / 1000.0;
    return i;
}

std::wstring widen(std::string_view utf8)
{
    if (utf8.empty())
        return std::wstring();
    const int n = ::MultiByteToWideChar(CP_UTF8, 0, utf8.data(), int(utf8.size()), nullptr, 0);
    std::wstring out(std::size_t(n), L'\0');
    ::MultiByteToWideChar(CP_UTF8, 0, utf8.data(), int(utf8.size()), out.data(), n);
    return out;
}

std::string narrow(std::wstring_view utf16)
{
    if (utf16.empty())
        return std::string();
    const int n = ::WideCharToMultiByte(CP_UTF8, 0, utf16.data(), int(utf16.size()), nullptr, 0, nullptr, nullptr);
    std::string out(std::size_t(n), '\0');
    ::WideCharToMultiByte(CP_UTF8, 0, utf16.data(), int(utf16.size()), out.data(), n, nullptr, nullptr);
    return out;
}

#else

namespace {

struct Start
{
    void (*fn)(void*);
    void* arg;
};

void* threadMain(void* p)
{
    const Start s = *static_cast<Start*>(p);
    delete static_cast<Start*>(p);
    s.fn(s.arg);
    return nullptr;
}

}  // namespace

bool startThread(std::size_t stackBytes, void (*fn)(void*), void* arg, bool join)
{
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, stackBytes);
    if (!join)
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    auto* s = new Start{fn, arg};
    pthread_t thread;
    const int err = pthread_create(&thread, &attr, threadMain, s);
    pthread_attr_destroy(&attr);
    if (err != 0) {
        delete s;
        return false;
    }
    if (join)
        pthread_join(thread, nullptr);
    return true;
}

#if defined(__GLIBC__) && !defined(__SANITIZE_ADDRESS__) && !defined(__SANITIZE_THREAD__)
namespace {

struct OnStack
{
    void (*fn)(void*);
    void* arg;
    ucontext_t from, on;
};

/// (`makecontext` passes numbers.)
void enterStack(unsigned high, unsigned low)
{
    auto* s = reinterpret_cast<OnStack*>(std::uintptr_t(high) << 32 | low);
    s->fn(s->arg);
}

}  // namespace

bool runOnStack(std::size_t stackBytes, void (*fn)(void*), void* arg)
{
    constexpr std::size_t kGuard = std::size_t(64) << 10;
    void* const low = ::mmap(nullptr, stackBytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_STACK, -1, 0);
    if (low == MAP_FAILED)
        return false;
    OnStack s{fn, arg, {}, {}};
    if (::mprotect(low, kGuard, PROT_NONE) != 0 || ::getcontext(&s.on) != 0) {
        ::munmap(low, stackBytes);
        return false;
    }
    script::setThreadStack(static_cast<char*>(low) + kGuard, stackBytes - kGuard);
    wasm::setThreadStack(static_cast<char*>(low) + kGuard);
    s.on.uc_stack.ss_sp = low;
    s.on.uc_stack.ss_size = stackBytes;
    s.on.uc_link = &s.from;
    const auto at = reinterpret_cast<std::uintptr_t>(&s);
    ::makecontext(&s.on, reinterpret_cast<void (*)()>(enterStack), 2, unsigned(at >> 32), unsigned(at));
    // (It comes back only when `fn` does: a program that ends leaves the process inside it.)
    const int rc = ::swapcontext(&s.from, &s.on);
    script::setThreadStack(nullptr, 0);
    ::munmap(low, stackBytes);
    return rc == 0;
}
#else
bool runOnStack(std::size_t, void (*)(void*), void*) { return false; }
#endif

#if defined(__APPLE__)
std::string exePath()
{
    char path[PATH_MAX], real[PATH_MAX];
    std::uint32_t size = sizeof path;
    if (::_NSGetExecutablePath(path, &size) != 0)
        return {};
    return ::realpath(path, real) ? real : path;
}

std::size_t usableCores() { return std::max(1u, std::thread::hardware_concurrency()); }
#else
std::string exePath() { return "/proc/self/exe"; }

std::size_t usableCores()
{
    cpu_set_t set;
    if (::sched_getaffinity(0, sizeof set, &set) == 0 && CPU_COUNT(&set) > 0)
        return std::size_t(CPU_COUNT(&set));
    return std::max(1u, std::thread::hardware_concurrency());
}
#endif

#if defined(PECHKA_PROFILE)
extern "C" void __gcov_dump(void);
void quickExit(int code)
{
    __gcov_dump();  // `_exit` leaves the profile unwritten
    ::_exit(code);
}
#else
void quickExit(int code) { ::_exit(code); }
#endif

#endif

}  // namespace os
}  // namespace pechka
