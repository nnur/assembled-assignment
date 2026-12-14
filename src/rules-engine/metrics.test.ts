import { expect, test } from "bun:test";
import { runMetric } from "./metrics.ts";
import { migrate } from "../db/migrate.ts";
import { EventStore } from "../db/store.ts";

let n = 0;
function snapshot(queue_id: string, ts: string, tickets_waiting: number) {
  return { event_id: `e${n++}`, type: "queue_snapshot", ts: `2026-05-26T${ts}Z`, queue_id, tickets_waiting };
}

function storeWith(...events: ReturnType<typeof snapshot>[]) {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const e of events) store.insert(e, "2026-05-26T12:00:00Z");
  return store;
}

test("tickets_waiting: each queue's latest snapshot at or before now", () => {
  const store = storeWith(
    snapshot("billing", "09:00:00", 5),
    snapshot("billing", "09:15:00", 12),
    snapshot("vip", "09:10:00", 2),
  );
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00Z"))).toEqual([
    { subject_id: "billing", value: 12 },
    { subject_id: "vip", value: 2 },
  ]);
});

test("tickets_waiting: a late, older snapshot does not replace a newer one", () => {
  const store = storeWith(
    snapshot("billing", "09:15:00", 12),
    snapshot("billing", "09:05:00", 3), // arrives last, but happened earlier
  );
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00Z"))).toEqual([
    { subject_id: "billing", value: 12 },
  ]);
});

test("tickets_waiting: ignores snapshots after now", () => {
  const store = storeWith(
    snapshot("billing", "09:15:00", 12),
    snapshot("billing", "09:45:00", 40),
  );
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00Z"))).toEqual([
    { subject_id: "billing", value: 12 },
  ]);
});

test("tickets_waiting: a time with milliseconds still sees the snapshot at that second", () => {
  const store = storeWith(snapshot("billing", "09:30:00", 18));
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-05-26T09:30:00.500Z"))).toEqual([
    { subject_id: "billing", value: 18 },
  ]);
});

function slaSnapshot(queue_id: string, ts: string, longest_wait_sec: number, sla_target_sec: number) {
  return { ...snapshot(queue_id, ts, 0), longest_wait_sec, sla_target_sec };
}

test("seconds_over_sla: each queue's latest longest wait minus its SLA target", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const event of [
    slaSnapshot("billing", "09:00:00", 300, 120), // older, replaced below
    slaSnapshot("billing", "09:15:00", 130, 120),
    slaSnapshot("tier_2", "09:15:00", 60, 300),
  ]) store.insert(event, "2026-05-26T12:00:00Z");
  expect(runMetric(store.db, "seconds_over_sla", new Date("2026-05-26T09:30:00Z"))).toEqual([
    { subject_id: "billing", value: 10 },
    { subject_id: "tier_2", value: -240 },
  ]);
});

function adherenceCheck(agent_id: string, ts: string, in_violation: boolean, violation_started_at: string | null) {
  return {
    event_id: `e${n++}`, type: "adherence_check", ts: `2026-05-26T${ts}Z`, agent_id, in_violation,
    violation_started_at: violation_started_at && `2026-05-26T${violation_started_at}Z`,
  };
}

test("seconds_out_of_adherence: time from the violation start to now, or 0 if in adherence", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const event of [
    adherenceCheck("a_19", "09:36:00", true, "09:35:00"),
    adherenceCheck("a_23", "09:36:00", true, null), // no start time given: count from the check
    adherenceCheck("a_31", "09:30:00", true, "09:29:00"),
    adherenceCheck("a_31", "09:40:00", false, null), // back in adherence
  ]) store.insert(event, "2026-05-26T12:00:00Z");
  expect(runMetric(store.db, "seconds_out_of_adherence", new Date("2026-05-26T09:46:00.500Z"))).toEqual([
    { subject_id: "a_19", value: 660 },
    { subject_id: "a_23", value: 600 },
    { subject_id: "a_31", value: 0 },
  ]);
});

test("metrics ignore anything older than the look-back window", () => {
  const store = storeWith(snapshot("billing", "09:00:00", 12));
  expect(runMetric(store.db, "tickets_waiting", new Date("2026-07-26T09:00:00Z"))).toEqual([]);
});

function adherenceStore(...events: ReturnType<typeof adherenceCheck>[]) {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const e of events) store.insert(e, "2026-05-26T12:00:00Z");
  return store;
}

test("seconds_out_of_adherence: with no violation start, counts from the first check of the current run of out checks", () => {
  const store = adherenceStore(
    adherenceCheck("a_23", "09:00:00", true, null), // an earlier run, ended by the check below
    adherenceCheck("a_23", "09:30:00", false, null),
    adherenceCheck("a_23", "10:00:00", true, null),
    adherenceCheck("a_23", "10:10:00", true, null),
    adherenceCheck("a_23", "10:20:00", true, null),
  );
  expect(runMetric(store.db, "seconds_out_of_adherence", new Date("2026-05-26T10:20:30Z"))).toEqual([{ subject_id: "a_23", value: 1230 }]);
});

test("seconds_out_of_adherence: the newest check's violation start wins when it has one", () => {
  const store = adherenceStore(adherenceCheck("a_23", "10:00:00", true, null), adherenceCheck("a_23", "10:10:00", true, "10:05:00"));
  expect(runMetric(store.db, "seconds_out_of_adherence", new Date("2026-05-26T10:20:00Z"))).toEqual([{ subject_id: "a_23", value: 900 }]);
});

function stateChange(agent_id: string, ts: string, new_state: string) {
  return { event_id: `e${n++}`, type: "agent_state_change", ts: `2026-05-26T${ts}Z`, agent_id, new_state };
}

test("seconds_on_call: time since the agent's newest change to on_call, or 0 when in another state", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  for (const event of [
    stateChange("a_11", "09:10:00", "on_call"),
    stateChange("a_19", "09:05:00", "on_call"),
    stateChange("a_19", "09:18:00", "available"), // the call ended
    stateChange("a_31", "09:09:00", "on_call"),
    stateChange("a_31", "09:20:00", "available"),
    stateChange("a_31", "09:30:00", "on_call"), // a new call: counts from here, not from 09:09
    stateChange("a_42", "10:30:00", "on_call"), // after now: ignored
  ]) store.insert(event, "2026-05-26T12:00:00Z");
  expect(runMetric(store.db, "seconds_on_call", new Date("2026-05-26T10:00:00.500Z"))).toEqual([
    { subject_id: "a_11", value: 3000 },
    { subject_id: "a_19", value: 0 },
    { subject_id: "a_31", value: 1800 },
  ]);
});
