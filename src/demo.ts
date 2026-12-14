// Starts the rules API, creates the example rules through it, then starts the event writer and the
// notification worker. All three share one start time, so their simulated clocks match. Shows everything on
// one terminal screen. Each program's own output goes to data/logs/. Ctrl-C stops all three.
import type { Subprocess } from "bun";
import { render } from "ink";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { Clock } from "./clock.ts";
import { DATABASE_PATH, openDatabase } from "./db/database.ts";
import { Screen } from "./demo/screen.tsx";

const API_URL = `http://localhost:${process.env.API_PORT ?? 3000}`;
const EXAMPLE_RULES = "data/rules.json";
const LOG_FOLDER = "data/logs";
const running: Subprocess[] = [];

function start(path: string, logName: string): void {
  const logPath = `${LOG_FOLDER}/${logName}.log`;
  writeFileSync(logPath, ""); // a fresh log each run
  const log = Bun.file(logPath);
  running.push(Bun.spawn([process.execPath, path], { env: process.env, stdout: log, stderr: log }));
}

async function waitForApi(): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const ready = await fetch(`${API_URL}/metrics`).then((response) => response.ok, () => false);
    if (ready) return;
    await Bun.sleep(100);
  }
  throw new Error(`rules API did not start at ${API_URL}`);
}

async function createExampleRules(): Promise<void> {
  const rules = JSON.parse(readFileSync(EXAMPLE_RULES, "utf8")) as { name: string }[];
  for (const rule of rules) {
    const response = await fetch(`${API_URL}/rules`, { method: "POST", body: JSON.stringify(rule) });
    if (response.status !== 201) throw new Error(`could not create rule "${rule.name}": ${await response.text()}`);
  }
}

function stop(exitCode = 0): never {
  for (const program of running) program.kill();
  process.exit(exitCode);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

try {
  mkdirSync(LOG_FOLDER, { recursive: true });
  process.env.PROCESS_START_TIME = new Date().toISOString();
  start("src/api/server.ts", "api");
  await waitForApi();
  await createExampleRules();

  start("src/write-events/write-events.ts", "write-events");
  start("src/notification-worker/cron.ts", "notification-worker");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}

const screen = render(
  createElement(Screen, {
    db: openDatabase(DATABASE_PATH, { readonly: true }),
    getNow: () => Clock.getCurrentDate(),
    speed: Number(process.env.SIM_SPEED ?? 1),
    refreshMs: 250,
  }),
);
await screen.waitUntilExit();
stop();
