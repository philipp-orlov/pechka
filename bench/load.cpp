// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A small HTTP/1.1 keep-alive load generator for pechka's benchmarks (no wrk on the machine): one thread for each
// connection, or `threads` for all of them; each connection sends requests one after another and reads each answer by
// its Content-Length: GET, or with `body bytes` POST with a body of that size. Many threads take the CPU from a server on
// the same cores.
//   load <port> <path> <connections> <seconds> [body bytes] [threads]
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

int main(int argc, char** argv)
{
    if (argc < 5) {
        std::fprintf(stderr, "usage: load <port> <path> <connections> <seconds> [body bytes] [threads]\n");
        return 2;
    }
    const int port = std::atoi(argv[1]);
    const std::string path = argv[2];
    const int connections = std::atoi(argv[3]);
    const int seconds = std::atoi(argv[4]);
    const std::size_t body = argc > 5 ? std::strtoul(argv[5], nullptr, 10) : 0;
    const std::string request = body ? "POST " + path + " HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\nContent-Length: " +
                                           std::to_string(body) + "\r\n\r\n" + std::string(body, 'x')
                                     : "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n\r\n";
    const int threadCount = argc > 6 ? std::min(std::max(std::atoi(argv[6]), 1), connections) : connections;
    std::atomic<bool> stop{false};
    std::atomic<long> done{0}, errors{0};
    std::vector<std::thread> threads;
    for (int t = 0; t < threadCount; ++t) {
        threads.emplace_back([&, t] {
            std::vector<pollfd> open;
            std::vector<std::string> read;  // of each connection: what has come of its answer
            const auto send = [&](int fd) {
                if (::send(fd, request.data(), request.size(), 0) == ssize_t(request.size()))
                    return true;
                ++errors;
                return false;
            };
            for (int c = t; c < connections; c += threadCount) {
                const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
                int one = 1;
                ::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
                sockaddr_in a{};
                a.sin_family = AF_INET;
                a.sin_port = htons(std::uint16_t(port));
                a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
                if (::connect(fd, reinterpret_cast<sockaddr*>(&a), sizeof a) != 0) {
                    ++errors;
                    ::close(fd);
                    continue;
                }
                open.push_back({fd, POLLIN, 0});
                read.emplace_back();
            }
            char chunk[65536];
            long mine = 0;
            bool ok = !open.empty();
            for (const pollfd& p : open)
                ok = ok && send(p.fd);
            while (ok && !stop.load(std::memory_order_relaxed)) {
                if (open.size() > 1)  // (one alone waits in recv)
                    ::poll(open.data(), nfds_t(open.size()), 100);
                for (std::size_t i = 0; ok && i < open.size(); ++i) {
                    if (open.size() > 1 && !open[i].revents)
                        continue;
                    const ssize_t n = ::recv(open[i].fd, chunk, sizeof chunk, 0);
                    if (n <= 0) {
                        ++errors;
                        ok = false;
                        break;
                    }
                    std::string& buf = read[i];
                    buf.append(chunk, std::size_t(n));
                    const std::size_t headEnd = buf.find("\r\n\r\n");
                    if (headEnd == std::string::npos)
                        continue;
                    const std::size_t at = std::min(buf.find("ontent-Length: "), buf.find("ontent-length: "));
                    const std::size_t length = at < headEnd ? std::strtoul(buf.c_str() + at + 15, nullptr, 10) : 0;
                    if (buf.size() < headEnd + 4 + length)
                        continue;
                    buf.clear();  // (one request at a time: nothing follows the answer)
                    ++mine;
                    ok = send(open[i].fd);
                }
            }
            done += mine;
            for (const pollfd& p : open)
                ::close(p.fd);
        });
    }
    std::this_thread::sleep_for(std::chrono::seconds(seconds));
    stop = true;
    for (auto& t : threads)
        t.join();
    std::printf("%.0f requests/s (%ld requests, %ld errors, %d connections, %d s)\n", double(done) / seconds, long(done),
                long(errors), connections, seconds);
    return 0;
}
