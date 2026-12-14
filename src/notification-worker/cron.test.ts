import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the cron skips a tick while the previous one is still running, so ticks never overlap", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cron-"));
  const tickLog = join(folder, "ticks.log");
  const cron = Bun.spawn([process.execPath, `${import.meta.dir}/cron.ts`], {
    env: { ...process.env, TICK_INTERVAL_MS: "50", TICK_SCRIPT: `${import.meta.dir}/test-fixtures/slow-tick.ts`, TICK_LOG: tickLog },
    stdout: "ignore",
  });
  await Bun.sleep(1500);
  cron.kill("SIGINT");
  await cron.exited;

  const lines = readFileSync(tickLog, "utf8").trim().split("\n");
  rmSync(folder, { recursive: true, force: true });
  expect(lines.length).toBeGreaterThanOrEqual(4); // at least two ticks ran
  expect(lines.every((line, index) => line === (index % 2 === 0 ? "start" : "end"))).toBe(true);
});
