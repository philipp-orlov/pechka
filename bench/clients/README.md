# Client benchmarks

The programs behind the `Bun.sql` and `Bun.redis` rows of the README. Each runs with pechka and with Bun.

1. Run `tests/services/run.sh build/pechka` once to start the containers.
2. Find each container's address: `docker inspect pk-pg --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'`
   (and `pk-redis`).
3. Run each program pinned to the fast cores, for example:
   `DATABASE_URL=postgres://pk:pkpass@172.17.0.2:5432/pkdb taskset -c 15-19 build/pechka bench/clients/sql_parallel.mjs`.

| Program | What it prints |
|---|---|
| `sql_parallel.mjs` | us a query, 20,000 queries at once, three rounds |
| `sql_latency.mjs` | one query at a time: average, percentiles and the number over 1 ms (us) |
| `redis_pipeline.mjs` | us a command, 100,000 `GET`s at once, four rounds (`REDIS_URL`) |
| `redis_latency.mjs` | one command at a time: average and percentiles (us) |
