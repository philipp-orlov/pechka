const next = Bun.cron.parse("30 6 * * MON-FRI", new Date("2026-12-25T12:00:00Z"));
console.log(next?.toISOString());

const job = Bun.cron("* * * * *", () => {
  console.log("add a log to the fire");
});
job.stop();
