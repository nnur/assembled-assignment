import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../db/migrate.ts";
import { EventStore, type RawEvent } from "../db/store.ts";
import { addExampleRules } from "../test-helpers.ts";
import { recentEvents, sentNotifications } from "./feed.ts";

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
  firstFiredAt: string,
  { sentAt = null as string | null, clearedAt = null as string | null, subjectId = "", message = null as string | null } = {},
) {
  db.query(
    `INSERT INTO alerts (rule_id, subject_id, first_fired_at, last_fired_at, notification_sent_at, cleared_at, message)
     SELECT id, $subject, $firstFired, $firstFired, $sent, $cleared, $message FROM rules WHERE name = $name`,
  ).run({ $name: ruleName, $subject: subjectId, $firstFired: firstFiredAt, $sent: sentAt, $cleared: clearedAt, $message: message });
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

test("notifications: one row per message sent, fired and cleared, newest last; nothing for an alert not yet sent", () => {
  const db = filledDb();
  openAlert(db, "Billing backlog", "2026-05-26T09:30:02.940Z", {
    sentAt: "2026-05-26T09:30:02.940Z",
    clearedAt: "2026-05-26T10:04:04.740Z",
    message: "Billing backlog · billing: 18 waiting · limit 15",
  });
  openAlert(db, "Tier 2 backlog", "2026-05-26T09:45:03.660Z");
  openAlert(db, "Billing agents out of adherence", "2026-05-26T09:46:00.000Z", {
    subjectId: "a_19",
    sentAt: "2026-05-26T09:46:00.000Z",
    message: "Billing agents out of adherence · a_19: out 11m · limit 10m",
  });

  expect(sentNotifications(db, 10)).toEqual([
    { status: "fired", rule: "Billing backlog", subject: "", message: "Billing backlog · billing: 18 waiting · limit 15", recipient: "lead_1", sentAt: "09:30" },
    { status: "fired", rule: "Billing agents out of adherence", subject: "a_19", message: "Billing agents out of adherence · a_19: out 11m · limit 10m", recipient: "lead_1", sentAt: "09:46" },
    { status: "cleared", rule: "Billing backlog", subject: "", message: "Cleared: Billing backlog", recipient: "lead_1", sentAt: "10:04" },
  ]);
  expect(sentNotifications(db, 1).map((notification) => notification.status)).toEqual(["cleared"]);
});
