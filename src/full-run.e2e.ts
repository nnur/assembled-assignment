// Runs the real programs together, like the demo, but at 600× speed against a temporary database:
// the rules API, the event writer and the notification worker's cron. Run with `bun run test:full-run`.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";

test("the real programs, run together, send each alert once and clear them", async () => {
  const folder = mkdtempSync(join(tmpdir(), "full-run-"));
  const port = 40000 + Math.floor(Math.random() * 10000);
  const env = {
    ...process.env,
    DATABASE_PATH: join(folder, "app.db"),
    API_PORT: String(port),
    SIM_START_AT: "2026-05-26T09:00:00Z",
    SIM_SPEED: "600", // the 90-minute day takes 9 seconds
    TICK_INTERVAL_MS: "100", // one tick per simulated minute
  };
  migrate(openDatabase(env.DATABASE_PATH));
  const spawn = (path: string, extraEnv = {}) =>
    Bun.spawn([process.execPath, path], { env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" });

  const api = spawn("src/api/server.ts");
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await fetch(`http://localhost:${port}/metrics`).then((response) => response.ok, () => false)) break;
      await Bun.sleep(100);
    }
    for (const rule of JSON.parse(readFileSync("data/rules.json", "utf8"))) {
      expect((await fetch(`http://localhost:${port}/rules`, { method: "POST", body: JSON.stringify(rule) })).status).toBe(201);
    }

    const sharedStart = { PROCESS_START_TIME: new Date().toISOString() };
    const writer = spawn("src/write-events/write-events.ts", sharedStart);
    const cron = spawn("src/notification-worker/cron.ts", sharedStart);
    expect(await writer.exited).toBe(0);
    await Bun.sleep(500);
    cron.kill("SIGINT");
    await cron.exited;

    const output = await new Response(cron.stdout).text();
    const errors = await new Response(cron.stderr).text();
    const notifications = output.split("\n").filter((line) => line.startsWith("[notify"));
    expect(errors).toBe("");
    expect(notifications.map((line) => line.replace(/ key=\S+\]/, "]").replace(/ · .*$/, ""))).toEqual([
      "[notify lead_1] Billing backlog",
      "[notify lead_1] Billing SLA breach",
      "[notify lead_2] Tier 2 backlog",
      "[notify lead_1] Billing agents out of adherence",
      "[notify lead_2] Tier 2 SLA breach",
      "[notify lead_1] Cleared: Billing backlog",
      "[notify lead_2] Tier 2 agents out of adherence",
      "[notify lead_1] Billing agents on long calls",
      "[notify lead_1] Cleared: Billing agents out of adherence (a_19)",
      "[notify lead_1] Billing agents on long calls",
      "[notify lead_2] Cleared: Tier 2 backlog",
      "[notify lead_1] Cleared: Billing SLA breach",
      "[notify lead_2] Cleared: Tier 2 SLA breach",
      "[notify lead_2] Tier 2 agents out of adherence",
      "[notify lead_1] Cleared: Billing agents on long calls (a_31)",
      // The clock runs past 10:30 while the last ticks finish, and a_42 has been on one call since 09:48.
      "[notify lead_1] Billing agents on long calls",
    ]);

    const db = openDatabase(env.DATABASE_PATH, { readonly: true });
    const alerts = db.query("SELECT rules.name, alerts.subject_id, alerts.notification_sent_at, alerts.resolved_at FROM alerts JOIN rules ON rules.id = alerts.rule_id ORDER BY alerts.id").all() as {
      name: string;
      subject_id: string;
      notification_sent_at: string | null;
      resolved_at: string | null;
    }[];
    expect(alerts).toHaveLength(10);
    expect(alerts.every((alert) => alert.notification_sent_at !== null)).toBe(true);
    expect(alerts.filter((alert) => alert.resolved_at === null).map((alert) => alert.subject_id)).toEqual(["a_88", "a_07", "a_23", "a_42"]);
  } finally {
    api.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);
