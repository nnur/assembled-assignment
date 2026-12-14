// The demo when its port is already taken, for example by a demo that is still running.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";
import { addExampleRules } from "./test-helpers.ts";

test("a demo whose port is taken stops with the API's error, and leaves the database alone", async () => {
  const folder = mkdtempSync(join(tmpdir(), "demo-"));
  const databasePath = join(folder, "app.db");
  const db = openDatabase(databasePath);
  migrate(db);
  addExampleRules(db); // the running demo's rules
  const ruleCount = db.query("SELECT COUNT(*) AS count FROM rules").get();
  const runningDemo = Bun.serve({ port: 0, fetch: () => new Response("ok") }); // holds the port

  const demo = Bun.spawn([process.execPath, "src/demo.ts"], {
    env: { ...process.env, DATABASE_PATH: databasePath, API_PORT: String(runningDemo.port), LOG_FOLDER: folder },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    expect(await demo.exited).toBe(1);
    expect(await new Response(demo.stderr).text()).toContain(`port ${runningDemo.port} in use`);
    expect(db.query("SELECT COUNT(*) AS count FROM rules").get()).toEqual(ruleCount);
  } finally {
    demo.kill();
    runningDemo.stop(true);
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}, 15_000);
