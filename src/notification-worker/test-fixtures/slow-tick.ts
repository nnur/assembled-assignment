// A stand-in tick for the cron test: notes when it starts and ends, and takes longer than the cron interval.
import { appendFileSync } from "node:fs";

const logPath = process.env.TICK_LOG!;
appendFileSync(logPath, "start\n");
await Bun.sleep(300);
appendFileSync(logPath, "end\n");
