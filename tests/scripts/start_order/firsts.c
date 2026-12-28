// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// firsts OUT LOAD PROGRAM ARGUMENTS < ADDRESSES : runs a program with a trap at the start of each of its functions, and writes
// the addresses of those that ran, in the order of their first calls. LOAD is the address of `Context::loadImage`: what its
// second argument was is written too, for each call. (Linux on arm64; the program is at a fixed place.)
#define _GNU_SOURCE
#include <elf.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ptrace.h>
#include <sys/uio.h>
#include <sys/user.h>
#include <sys/wait.h>
#include <unistd.h>
static const uint32_t kTrap = 0xd4200000;  // brk #0
enum { kBase = 0x400000, kSize = 0x2800000 };
static uint32_t place[kSize / 4], was[kSize / 4];  // of a function: whether it has a trap (1), or had one (2)

static void set(pid_t t, uint64_t i, uint32_t to)
{
    uint64_t two = (uint64_t)ptrace(PTRACE_PEEKTEXT, t, (void*)(kBase + 4 * (i & ~1ull)), 0);
    memcpy((char*)&two + 4 * (i & 1), &to, 4);
    ptrace(PTRACE_POKETEXT, t, (void*)(kBase + 4 * (i & ~1ull)), (void*)two);
}

int main(int argc, char** argv)
{
    if (argc < 4)
        return 2;
    unsigned long long at;
    while (scanf("%llx", &at) == 1)
        if (at >= kBase && at < kBase + kSize && at % 4 == 0)
            place[(at - kBase) / 4] = 1;
    FILE* out = fopen(argv[1], "w");
    const uint64_t load = (strtoull(argv[2], 0, 16) - kBase) / 4;
    const pid_t first = fork();
    if (!first) {
        fclose(stdin);
        ptrace(PTRACE_TRACEME, 0, 0, 0);
        execv(argv[3], argv + 3);
        _exit(9);
    }
    int status;
    waitpid(first, &status, 0);
    ptrace(PTRACE_SETOPTIONS, first, 0, PTRACE_O_TRACECLONE | PTRACE_O_EXITKILL);
    for (uint64_t i = 0; i < kSize / 4; i += 2) {
        if (!place[i] && !place[i + 1])
            continue;
        errno = 0;
        uint64_t two = (uint64_t)ptrace(PTRACE_PEEKTEXT, first, (void*)(kBase + 4 * i), 0);
        if (errno)
            continue;
        memcpy(was + i, &two, 8);
        for (int k = 0; k < 2; ++k)
            if (place[i + k])
                memcpy((char*)&two + 4 * k, &kTrap, 4);
        ptrace(PTRACE_POKETEXT, first, (void*)(kBase + 4 * i), (void*)two);
    }
    unsigned count = 0;
    for (pid_t t = first;;) {
        const int event = status >> 16, stop = WSTOPSIG(status);
        int give = event || stop == SIGTRAP || stop == SIGSTOP ? 0 : stop;
        struct user_regs_struct r;
        struct iovec io = {&r, sizeof r};
        if (!event && stop == SIGTRAP && ptrace(PTRACE_GETREGSET, t, (void*)NT_PRSTATUS, &io) == 0) {
            const uint64_t i = (r.pc - kBase) / 4;
            if (r.pc >= kBase && i < kSize / 4 && place[i] == 1) {
                set(t, i, was[i]);
                if (i == load) {
                    fprintf(out, "%llx\n", (unsigned long long)r.regs[1]);
                    ptrace(PTRACE_SINGLESTEP, t, 0, 0);
                    waitpid(t, &status, __WALL);
                    set(t, i, kTrap);
                } else {
                    place[i] = 2;
                }
                fprintf(out, "%llx\n", (unsigned long long)r.pc);
                ++count;
            }
        }
        ptrace(PTRACE_CONT, t, 0, give);
        do {
            t = waitpid(-1, &status, __WALL);
            if (t < 0) {
                fprintf(stderr, "%u functions\n", count);
                return fclose(out);
            }
        } while (WIFEXITED(status) || WIFSIGNALED(status));
    }
}
