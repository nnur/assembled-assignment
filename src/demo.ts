// Runs the rules API, event writer and notification worker on one shared clock, and opens the rules page.
// It empties the database only once its API is listening, so a demo on a busy port changes nothing.
import type { Subprocess } from "bun";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";

const API_URL = `http://localhost:${process.env.API_PORT ?? 3000}`;
const EXAMPLE_RULES = "data/rules.json";
const LOG_FOLDER = process.env.LOG_FOLDER ?? "data/logs";
const API_READY_LINE = "rules API on"; // what src/api/server.ts prints once it is listening
const running: Subprocess[] = [];

function start(path: string, logName: string): { program: Subprocess; logPath: string } {
  const logPath = `${LOG_FOLDER}/${logName}.log`;
  // A fresh log each run. Output and errors share one file handle, so neither writes over the other.
  const log = openSync(logPath, "w");
  const program = Bun.spawn([process.execPath, path], { env: process.env, stdout: log, stderr: log });
  closeSync(log); // the program has its own copy
  running.push(program);
  return { program, logPath };
}

/** Waits until our own API says it is listening. If it exits first, fails with its error. */
async function waitForApi({ program, logPath }: { program: Subprocess; logPath: string }): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const log = readFileSync(logPath, "utf8");
    if (log.includes(API_READY_LINE)) return;
    if (program.exitCode !== null) throw new Error(`The rules API could not start:\n${log.trim()}`);
    await Bun.sleep(100);
  }
  throw new Error(`rules API did not start at ${API_URL}`);
}

/** Empties the database: drops every table and creates them again. Keeps the file, which the API already has open. */
function resetDatabase(): void {
  const db = openDatabase();
  db.run("PRAGMA foreign_keys = OFF"); // so tables can be dropped in any order
  const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").values().flat();
  db.transaction(() => {
    for (const table of tables) db.run(`DROP TABLE "${table}"`);
  })();
  migrate(db);
  db.close();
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
  await waitForApi(start("src/api/server.ts", "api"));
  resetDatabase();
  await createExampleRules();

  start("src/write-events/write-events.ts", "write-events");
  start("src/notification-worker/cron.ts", "notification-worker");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}

console.log(`Demo running. Rules page: ${API_URL}  (Ctrl-C stops everything)`);
if (process.platform === "darwin") Bun.spawn(["open", API_URL]);
