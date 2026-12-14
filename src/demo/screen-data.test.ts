import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../db/migrate.ts";
import { EventStore, type RawEvent } from "../db/store.ts";
import { addExampleRules } from "../test-helpers.ts";
import { alertCards, recentEvents, ruleStatuses } from "./screen-data.ts";

function filledDb() {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const events: RawEvent[] = readFileSync("data/events.jsonl", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  for (const event of events) store.insert(event, "2026-05-26T12:00:00Z");
  addExampleRules(store.db);
  return store.db;
}

function openAlert(
  db: ReturnType<typeof filledDb>,
  ruleName: string,
  openedAt: string,
  { sentAt = null as string | null, resolvedAt = null as string | null, subjectId = "" } = {},
) {
  db.query(
    `INSERT INTO alerts (rule_id, subject_id, opened_at, last_firing_at, notification_sent_at, resolved_at)
     SELECT id, $subject, $opened, $opened, $sent, $resolved FROM rules WHERE name = $name`,
  ).run({ $name: ruleName, $subject: subjectId, $opened: openedAt, $sent: sentAt, $resolved: resolvedAt });
}

test("recent events are described in plain words, newest last, and nothing after now", () => {
  const events = recentEvents(filledDb(), new Date("2026-05-26T09:28:30Z"), 3);
  expect(events).toEqual([
    { time: "09:25", kind: "agent", text: "a_07 available → on_call" },
    { time: "09:25", kind: "queue", text: "billing 12 waiting · wait 90s / 120s SLA" },
    { time: "09:28", kind: "agent", text: "a_23 on_call → available" },
  ]);
});

test("adherence events say whether the agent is in or out", () => {
  const events = recentEvents(filledDb(), new Date("2026-05-26T09:46:00Z"), 200).filter((event) => event.kind === "adherence");
  expect(events.at(0)?.text).toBe("a_31 in adherence");
  expect(events.find((event) => event.text.startsWith("a_19 out"))?.text).toBe("a_19 out: on_break, should be available");
});

test("each rule shows its condition, its worst subject right now, and whether its alert is open", () => {
  const db = filledDb();
  openAlert(db, "Billing backlog", "2026-05-26T09:30:02.940Z");
  const statuses = ruleStatuses(db, new Date("2026-05-26T09:30:00.500Z"));

  expect(statuses[0]).toEqual({ name: "Billing backlog", condition: "billing tickets waiting > 15", current: "queue billing: 18 waiting · limit 15", recipient: "lead_1", firing: true });
  expect(statuses[1]).toEqual({ name: "Tier 2 backlog", condition: "tier_2 tickets waiting > 5", current: "queue tier_2: 1 waiting · limit 5", recipient: "lead_2", firing: false });
  expect(statuses.map((status) => [status.condition, status.current]).slice(2)).toEqual([
    ["billing over SLA by > 0s", "queue billing: 10s over SLA · limit 0s"],
    ["tier_2 over SLA by > 0s", "queue tier_2: 4m under SLA · limit 0s"],
    ["any of 4 agents out of adherence for > 10m", "agent a_07: in adherence · limit 10m"],
    ["any of 4 agents out of adherence for > 10m", "agent a_11: in adherence · limit 10m"],
    ["any of 4 agents on one call for > 45m", "agent a_42: on a call 23m · limit 45m"],
  ]);
  expect(ruleStatuses(db, new Date("2026-05-26T10:21:40.000Z"))[5]?.current).toBe("agent a_88: out 21m 40s · limit 10m");
});

test("the alert cards: one per alert, newest last, firing or cleared, with both times and whether the lead was told", () => {
  const db = filledDb();
  openAlert(db, "Billing backlog", "2026-05-26T09:30:02.940Z", { sentAt: "2026-05-26T09:30:02.940Z", resolvedAt: "2026-05-26T10:04:04.740Z" });
  openAlert(db, "Tier 2 backlog", "2026-05-26T09:45:03.660Z");
  openAlert(db, "Billing agents out of adherence", "2026-05-26T09:46:00.000Z", { subjectId: "a_19", sentAt: "2026-05-26T09:46:00.000Z" });

  expect(alertCards(db, 10)).toEqual([
    { rule: "Billing backlog", subject: "", recipient: "lead_1", sent: true, status: "cleared", firedAt: "09:30", clearedAt: "10:04" },
    { rule: "Tier 2 backlog", subject: "", recipient: "lead_2", sent: false, status: "firing", firedAt: "09:45", clearedAt: null },
    { rule: "Billing agents out of adherence", subject: "a_19", recipient: "lead_1", sent: true, status: "firing", firedAt: "09:46", clearedAt: null },
  ]);
  expect(alertCards(db, 1).map((card) => card.rule)).toEqual(["Billing agents out of adherence"]);
});
