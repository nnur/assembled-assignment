import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { openDatabase } from "./database.ts";
import { migrate } from "./migrate.ts";

const tables = (db: Database) =>
  (db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
    (row) => row.name,
  );

test("creates the event, rules and alerts tables", () => {
  const db = new Database(":memory:");
  migrate(db);
  expect(tables(db)).toEqual(["adherence_checks", "agent_state_changes", "alerts", "queue_snapshots", "rules", "sqlite_sequence"]);
});

test("is safe to run again and keeps the data", () => {
  const db = new Database(":memory:");
  migrate(db);
  db.run("INSERT INTO queue_snapshots (event_id, ts, received_at) VALUES ('evt_1', 't', 't')");
  migrate(db);
  expect(db.query("SELECT COUNT(*) AS n FROM queue_snapshots").get()).toEqual({ n: 1 });
});

test("creates indexes for the metric queries", () => {
  const db = new Database(":memory:");
  migrate(db);
  const indexes = db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_by_%' ORDER BY name").all();
  expect(indexes).toEqual([
    { name: "adherence_checks_by_agent_time" },
    { name: "agent_state_changes_by_agent_time" },
    { name: "queue_snapshots_by_queue_time" },
  ]);
});

test("foreign keys are on: an alert must belong to a rule that exists", () => {
  const db = openDatabase(":memory:");
  migrate(db);
  expect(() => db.run("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (99, 't', 't')")).toThrow("FOREIGN KEY constraint failed");
});
