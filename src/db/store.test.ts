import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "./migrate.ts";
import { EventStore } from "./store.ts";
import type { RawEvent } from "./store.ts";
import { runMetric } from "../rules-engine/metrics.ts";

const events: RawEvent[] = readFileSync("data/events.jsonl", "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

const RECEIVED = "2026-05-26T12:00:00Z";

function filledStore() {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const e of events) store.insert(e, RECEIVED);
  return store;
}

const count = (store: EventStore, table: string) =>
  (store.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("stores each event type in its own table", () => {
  const store = filledStore();
  expect(count(store, "queue_snapshots")).toBe(24);
  expect(count(store, "agent_state_changes")).toBe(31);
  expect(count(store, "adherence_checks")).toBe(40); // 41 lines, one is a duplicate
});

test("a duplicate event_id keeps the first copy", () => {
  const store = filledStore();
  const row = store.db.query("SELECT ts FROM adherence_checks WHERE event_id = 'evt_01HXYZ050'").get();
  expect(row).toEqual({ ts: "2026-05-26T09:36:00.000Z" });
});

test("keeps received_at, and stores queue_ids as JSON with nulls kept as null", () => {
  const store = filledStore();
  const row = store.db
    .query("SELECT received_at, queue_ids, previous_state FROM agent_state_changes WHERE event_id = 'evt_01HXYZ004'")
    .get();
  expect(row).toEqual({ received_at: "2026-05-26T12:00:00.000Z", queue_ids: '["billing","vip"]', previous_state: null });
});

const emptyStore = () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  return store;
};
const billing = (eventId: string, ts: unknown, ticketsWaiting: number) =>
  ({ event_id: eventId, ts, type: "queue_snapshot", queue_id: "billing", tickets_waiting: ticketsWaiting }) as RawEvent;

test("event times are stored in UTC, so a time written with an offset compares correctly", () => {
  const store = emptyStore();
  store.insert(billing("e1", "2026-05-26T10:00:00+01:00", 20), RECEIVED); // 09:00 UTC
  store.insert(
    { event_id: "e2", ts: "2026-05-26T09:05:00Z", type: "adherence_check", agent_id: "a_19", in_violation: true, violation_started_at: "2026-05-26T10:00:00+01:00" } as RawEvent,
    RECEIVED,
  );

  expect(store.db.query("SELECT ts FROM queue_snapshots").get()).toEqual({ ts: "2026-05-26T09:00:00.000Z" });
  expect(store.db.query("SELECT violation_started_at FROM adherence_checks").get()).toEqual({ violation_started_at: "2026-05-26T09:00:00.000Z" });
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00Z"))).toEqual([{ subject_id: "billing", value: 20 }]);
});

test("a time with milliseconds sorts after the same second without them", () => {
  const store = emptyStore();
  store.insert(billing("e1", "2026-05-26T09:00:00Z", 5), RECEIVED);
  store.insert(billing("e2", "2026-05-26T09:00:00.500Z", 20), RECEIVED);
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00Z"))).toEqual([{ subject_id: "billing", value: 20 }]);
});

test("a bad event is skipped and logged: no time, a time that isn't a date, or no queue or agent", () => {
  const store = emptyStore();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  store.insert(billing("e1", undefined, 20), RECEIVED);
  store.insert(billing("e2", "yesterday-ish", 20), RECEIVED);
  store.insert({ event_id: "e3", ts: "2026-05-26T09:00:00Z", type: "queue_snapshot", tickets_waiting: 20 } as RawEvent, RECEIVED);
  const messages = warn.mock.calls.map(([message]) => message);
  warn.mockRestore();

  expect(count(store, "queue_snapshots")).toBe(0);
  expect(messages).toEqual([
    "skipping event e1: ts is not a valid time",
    "skipping event e2: ts is not a valid time",
    "skipping event e3: queue_id is missing",
  ]);
});
