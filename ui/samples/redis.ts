import { redis, RedisClient } from "bun"; // reads REDIS_URL

await redis.set("stove", "warm");
await redis.expire("stove", 3600);

// The commands of one turn go out together, in one pipeline.
const [stove, visits] = await Promise.all([
  redis.get("stove"),
  redis.incr("visits"),
]);

const subscriber = new RedisClient();
await subscriber.subscribe("orders", (message, channel) => {
  console.log(channel, message);
});
await redis.publish("orders", "1 cord of birch");
