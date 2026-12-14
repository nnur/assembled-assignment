import { expect, test } from "bun:test";
import { migrate } from "../db/migrate.ts";
import { EventStore, type RawEvent } from "../db/store.ts";
import { RuleStore } from "../rules-engine/rules.ts";
import { runTick } from "./run-tick.ts";

const at = (time: string) => `2026-05-26T${time}Z`;
const billingSnapshot = (eventId: string, time: string, ticketsWaiting: number) =>
  ({ event_id: eventId, ts: at(time), type: "queue_snapshot", queue_id: "billing", tickets_waiting: ticketsWaiting }) as RawEvent;

test("a rule turned off and back on alerts again for a new breach", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const rules = new RuleStore(store.db);
  const id = rules.add({
    name: "Billing backlog",
    metric: "tickets_waiting",
    subjects: ["billing"],
    operator: ">",
    threshold: 15,
    at_least: 1,
    clear_window_sec: 300,
    recipient_id: "lead_1",
    enabled: true,
    alert_per: "rule",
  })!;
  const sent: string[] = [];
  const send = (_recipientId: string, message: string) => void sent.push(message);

  store.insert(billingSnapshot("e1", "09:00:00", 20), at("09:00:00"));
  runTick(store.db, new Date(at("09:00:00")), send);
  rules.setEnabled(id, false, new Date(at("09:10:00")));
  store.insert(billingSnapshot("e2", "10:00:00", 2), at("10:00:00"));
  store.insert(billingSnapshot("e3", "12:00:00", 25), at("12:00:00"));
  rules.setEnabled(id, true, new Date(at("12:00:00")));
  runTick(store.db, new Date(at("12:00:00")), send);

  expect(sent).toEqual(["Billing backlog: billing at 20", "Billing backlog: billing at 25"]);
});

test("a clear message that fails to send is reported, and not sent again", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  new RuleStore(store.db).add({
    name: "Billing backlog",
    metric: "tickets_waiting",
    subjects: ["billing"],
    operator: ">",
    threshold: 15,
    at_least: 1,
    clear_window_sec: 0,
    recipient_id: "lead_1",
    enabled: true,
    alert_per: "rule",
  });
  const sent: string[] = [];
  const failingClears = (_recipientId: string, message: string) => {
    if (message.startsWith("Cleared")) throw new Error("Slack is down");
    sent.push(message);
  };

  store.insert(billingSnapshot("e1", "09:00:00", 20), at("09:00:00"));
  runTick(store.db, new Date(at("09:00:00")), failingClears);
  store.insert(billingSnapshot("e2", "09:01:00", 2), at("09:01:00"));
  const { clearFailed } = runTick(store.db, new Date(at("09:01:00")), failingClears);
  runTick(store.db, new Date(at("09:02:00")), (_recipientId, message) => void sent.push(message));

  expect(clearFailed.map((alert) => alert.rule.name)).toEqual(["Billing backlog"]);
  expect(sent).toEqual(["Billing backlog: billing at 20"]);
});

test("each notification carries an idempotency key: the alert id plus fired or cleared", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  new RuleStore(store.db).add({
    name: "Billing backlog",
    metric: "tickets_waiting",
    subjects: ["billing"],
    operator: ">",
    threshold: 15,
    at_least: 1,
    clear_window_sec: 0,
    recipient_id: "lead_1",
    enabled: true,
    alert_per: "rule",
  });
  const keys: string[] = [];
  const send = (_recipientId: string, _message: string, idempotencyKey: string) => void keys.push(idempotencyKey);

  store.insert(billingSnapshot("e1", "09:00:00", 20), at("09:00:00"));
  runTick(store.db, new Date(at("09:00:00")), send);
  store.insert(billingSnapshot("e2", "09:01:00", 2), at("09:01:00"));
  runTick(store.db, new Date(at("09:01:00")), send);
  store.insert(billingSnapshot("e3", "09:02:00", 25), at("09:02:00"));
  runTick(store.db, new Date(at("09:02:00")), send);

  expect(keys).toEqual(["1-fired", "1-cleared", "2-fired"]);
});
