#!/bin/sh
# The clients of outside services (Bun.redis, Bun.sql, Bun.s3) against real servers in Docker: Redis 7, PostgreSQL 15
# and MinIO. Each tests/services/*.mjs runs with pechka and its output is compared with the .out file next to it (made
# with Bun 1.3.0). The containers are started when they are not running, and left running.
# usage: tests/services/run.sh path/to/pechka [test.mjs ...]
P=$(realpath "$1"); shift
cd "$(dirname "$0")" || exit 1
command -v docker > /dev/null || { echo "services: skipped (no docker)"; exit 0; }
start() {  # name, image, then docker run arguments
    name=$1; image=$2; shift 2
    if [ -z "$(docker ps -q -f name="^$name$")" ]; then
        docker rm -f "$name" > /dev/null 2>&1
        docker run -d --name "$name" "$@" "$image" $CMD > /dev/null || exit 1
    fi
}
CMD= start pk-redis redis:7-alpine -p 127.0.0.1:56379:6379
CMD= start pk-pg postgres:15-alpine -e POSTGRES_PASSWORD=pkpass -e POSTGRES_USER=pk -e POSTGRES_DB=pkdb -p 127.0.0.1:55432:5432
CMD="server /data" start pk-minio minio/minio:RELEASE.2023-03-20T20-16-18Z -e MINIO_ROOT_USER=pkminio \
    -e MINIO_ROOT_PASSWORD=pkminiosecret -p 127.0.0.1:59000:9000
# Until each answers.
for i in $(seq 60); do
    docker exec pk-pg pg_isready -q -U pk > /dev/null 2>&1 && docker exec pk-redis redis-cli ping > /dev/null 2>&1 &&
        curl -sf http://127.0.0.1:59000/minio/health/live > /dev/null && break
    sleep 0.5
done
# The bucket of the S3 test (MinIO takes a directory of its data for one).
docker exec pk-minio mkdir -p /data/pechka-test
export REDIS_URL=redis://127.0.0.1:56379
export DATABASE_URL=postgres://pk:pkpass@127.0.0.1:55432/pkdb
export S3_ENDPOINT=http://127.0.0.1:59000 S3_ACCESS_KEY_ID=pkminio S3_SECRET_ACCESS_KEY=pkminiosecret S3_BUCKET=pechka-test
fail=0; n=0
for t in ${@:-*.mjs}; do
    [ -f "$t" ] || continue
    n=$((n + 1))
    actual=$(timeout 60 "$P" "$t" 2>&1; echo "exit $?")
    if [ "$actual" != "$(cat "${t%.mjs}.out")" ]; then
        echo "FAIL $t"
        printf '%s\n' "$actual" | diff "${t%.mjs}.out" - | head -20
        fail=$((fail + 1))
    fi
done
echo "services: $((n - fail))/$n passed"
[ "$fail" -eq 0 ]
