# Bun.serve: first numbers

2026-11-27, arm64 (20 cores), Release, `bench/load.cpp` (32 keep-alive connections, 3 s, on the same machine),
the body `Hello, World!`. No Bun on the machine; node 22 for scale.

| Server | Requests/s | Resident size |
|---|--:|--:|
| pechka, a static `Response` in `routes` (answered in C++) | 223,000 | 24 MB |
| pechka, `fetch` handler | 116,000 (65,000 before requests were made lazily) | 24 MB |
| node 22, `http.createServer` | 122,000 | 66 MB |
