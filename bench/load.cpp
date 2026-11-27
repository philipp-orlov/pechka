// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A small HTTP/1.1 keep-alive load generator for pechka's benchmarks (no wrk on the machine): one thread for each
// connection, each sending GET requests one after another and reading each answer by its Content-Length.
//   load <port> <path> <connections> <seconds>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>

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
        std::fprintf(stderr, "usage: load <port> <path> <connections> <seconds>\n");
        return 2;
    }
    const int port = std::atoi(argv[1]);
    const std::string path = argv[2];
    const int connections = std::atoi(argv[3]);
    const int seconds = std::atoi(argv[4]);
    const std::string request = "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n\r\n";
    std::atomic<bool> stop{false};
    std::atomic<long> done{0}, errors{0};
    std::vector<std::thread> threads;
    for (int c = 0; c < connections; ++c) {
        threads.emplace_back([&] {
            const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
            int one = 1;
            ::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
            sockaddr_in a{};
            a.sin_family = AF_INET;
            a.sin_port = htons(std::uint16_t(port));
            a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            if (::connect(fd, reinterpret_cast<sockaddr*>(&a), sizeof a) != 0) {
                ++errors;
                return;
            }
            std::string buf;
            char chunk[65536];
            long mine = 0;
            while (!stop.load(std::memory_order_relaxed)) {
                if (::send(fd, request.data(), request.size(), 0) != ssize_t(request.size())) {
                    ++errors;
                    break;
                }
                // Read the head, then the body by Content-Length.
                std::size_t headEnd;
                while ((headEnd = buf.find("\r\n\r\n")) == std::string::npos) {
                    const ssize_t n = ::recv(fd, chunk, sizeof chunk, 0);
                    if (n <= 0) {
                        ++errors;
                        goto out;
                    }
                    buf.append(chunk, std::size_t(n));
                }
                {
                    std::size_t length = 0;
                    const std::size_t cl = buf.find("ontent-Length: ");
                    const std::size_t cl2 = buf.find("ontent-length: ");
                    const std::size_t at = cl < headEnd ? cl : cl2;
                    if (at < headEnd)
                        length = std::strtoul(buf.c_str() + at + 15, nullptr, 10);
                    const std::size_t total = headEnd + 4 + length;
                    while (buf.size() < total) {
                        const ssize_t n = ::recv(fd, chunk, sizeof chunk, 0);
                        if (n <= 0) {
                            ++errors;
                            goto out;
                        }
                        buf.append(chunk, std::size_t(n));
                    }
                    buf.erase(0, total);
                }
                ++mine;
            }
        out:
            done += mine;
            ::close(fd);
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
