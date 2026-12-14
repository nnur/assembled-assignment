// Starts the rules API, creates the example rules through it, then starts the event writer and the
// notification worker. All three share one start time, so their simulated clocks match. Opens the rules page
// in the browser. Each program's own output goes to data/logs/. Ctrl-C stops all three.
// The page's Restart button starts it all over: the API passes the request here as a SIGUSR1 signal.
import type { Subprocess } from "bun";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DATABASE_PATH, openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";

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

async function startAll(): Promise<void> {
  process.env.PROCESS_START_TIME = new Date().toISOString();
  start("src/api/server.ts", "api");
  await waitForApi();
  await createExampleRules();

  start("src/write-events/write-events.ts", "write-events");
  start("src/notification-worker/cron.ts", "notification-worker");
}

async function stopAll(): Promise<void> {
  for (const program of running) program.kill();
  await Promise.all(running.map((program) => program.exited));
  running.length = 0;
}

function resetDatabase(): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(DATABASE_PATH + suffix, { force: true });
  const db = openDatabase();
  migrate(db);
  db.close();
}

function stop(exitCode = 0): never {
  for (const program of running) program.kill();
  process.exit(exitCode);
}

function fail(error: unknown): never {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}

let restarting = false;
async function restart(): Promise<void> {
  if (restarting) return; // a second click while restarting does nothing
  restarting = true;
  console.log("Restarting the demo…");
  await stopAll();
  resetDatabase();
  await startAll();
  restarting = false;
  console.log("Demo restarted.");
}

process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
process.on("SIGUSR1", () => restart().catch(fail));

process.env.DEMO = "1"; // tells the API it can pass restart requests here
mkdirSync(LOG_FOLDER, { recursive: true });
await startAll().catch(fail);

console.log(`Demo running. Rules page: ${API_URL}  (Ctrl-C stops everything)`);
if (process.platform === "darwin") Bun.spawn(["open", API_URL]);
