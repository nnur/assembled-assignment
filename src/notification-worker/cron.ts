import type { Subprocess } from "bun";

// Simulated cron: every interval, start a notification tick as its own process, like a real cron job would.
// If the previous tick is still running, it skips this one, so two ticks never send the same alert.
const INTERVAL_MS = Number(process.env.TICK_INTERVAL_MS ?? 1000);
const TICK_SCRIPT = process.env.TICK_SCRIPT ?? `${import.meta.dir}/tick-script.ts`;

// Every tick process shares the cron's start time, so they all read the same simulated clock.
process.env.PROCESS_START_TIME ??= new Date().toISOString();

let runningTick: Subprocess | null = null;

setInterval(() => {
  if (runningTick) return console.log(new Date().toISOString(), "previous tick still running, skipped this one");
  const tick = Bun.spawn([process.execPath, TICK_SCRIPT], { env: process.env, stdout: "inherit", stderr: "inherit" });
  runningTick = tick;
  tick.exited.then(() => {
    runningTick = null;
  });
}, INTERVAL_MS);

function stop() {
  runningTick?.kill();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
