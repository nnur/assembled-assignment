import { expect, spyOn, test } from "bun:test";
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

  expect(sent).toEqual(["Billing backlog · billing: 20 waiting · limit 15", "Billing backlog · billing: 25 waiting · limit 15"]);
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
  expect(sent).toEqual(["Billing backlog · billing: 20 waiting · limit 15"]);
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

test("a rule that throws is reported, and every other rule still runs", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const rules = new RuleStore(store.db);
  const rule = (name: string, queue: string, clearWindowSec: number) => ({
    name,
    metric: "tickets_waiting" as const,
    subjects: [queue],
    operator: ">" as const,
    threshold: 15,
    at_least: 1,
    clear_window_sec: clearWindowSec,
    recipient_id: "lead_1",
    enabled: true,
    alert_per: "rule" as const,
  });
  rules.add(rule("Huge clear window", "billing", 9_000_000_000_000)); // clearing it makes an invalid date
  rules.add(rule("Tier 2 backlog", "tier_2", 300));
  store.db.run("INSERT INTO rules (name, metric, subjects, operator, threshold, at_least, clear_window_sec, recipient_id, enabled) VALUES ('Unknown metric', 'no_such_metric', '[\"billing\"]', '>', 0, 1, 0, 'lead_1', 1)");
  const sent: string[] = [];
  const send = (_recipientId: string, message: string) => void sent.push(message);

  store.insert(billingSnapshot("e1", "09:00:00", 20), at("09:00:00"));
  runTick(store.db, new Date(at("09:00:00")), send);
  store.insert(billingSnapshot("e2", "09:01:00", 2), at("09:01:00"));
  store.insert({ event_id: "e3", ts: at("09:01:00"), type: "queue_snapshot", queue_id: "tier_2", tickets_waiting: 30 } as RawEvent, at("09:01:00"));
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  const { broken } = runTick(store.db, new Date(at("09:01:00")), send);
  const logged = consoleError.mock.calls.map((call) => call.slice(0, 2));
  consoleError.mockRestore();

  expect(sent).toEqual(["Huge clear window · billing: 20 waiting · limit 15", "Tier 2 backlog · tier_2: 30 waiting · limit 15"]);
  expect(broken.map(({ rule }) => rule.name)).toEqual(["Unknown metric"]); // a metric that failed; the tick script logs it
  // a rule whose alerts failed to update is logged where it failed
  expect(logged).toEqual([["2026-05-26T09:01:00.000Z", 'rule "Huge clear window" failed, skipped this tick:']]);
});

test("a notification says each subject's value with its unit, and the rule's limit", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const rules = new RuleStore(store.db);
  const rule = { operator: ">", at_least: 1, clear_window_sec: 300, recipient_id: "lead_1", enabled: true, alert_per: "rule" } as const;
  rules.add({ ...rule, name: "Billing backlog", metric: "tickets_waiting", subjects: ["billing"], threshold: 15 });
  rules.add({ ...rule, name: "Agents out", metric: "seconds_out_of_adherence", subjects: ["a_19", "a_31"], threshold: 600 });
  const adherence = (eventId: string, agentId: string, startedAt: string) =>
    ({ event_id: eventId, ts: at("09:40:00"), type: "adherence_check", agent_id: agentId, in_violation: true, violation_started_at: at(startedAt) }) as RawEvent;
  store.insert(billingSnapshot("e1", "09:30:00", 18), at("09:30:00"));
  store.insert(adherence("e2", "a_19", "09:35:00"), at("09:40:00"));
  store.insert(adherence("e3", "a_31", "09:34:00"), at("09:40:00"));
  const sent: string[] = [];

  runTick(store.db, new Date(at("09:46:00")), (_recipientId, message) => void sent.push(message));

  expect(sent).toEqual(["Billing backlog · billing: 18 waiting · limit 15", "Agents out · a_19: out 11m, a_31: out 12m · limit 10m"]);
});

test("the message sent is saved on its alert, so the rules page can show it; a failed send saves nothing", () => {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const rules = new RuleStore(store.db);
  const rule = { metric: "tickets_waiting", operator: ">", threshold: 15, at_least: 1, clear_window_sec: 300, recipient_id: "lead_1", enabled: true, alert_per: "rule" } as const;
  rules.add({ ...rule, name: "Billing backlog", subjects: ["billing"] });
  rules.add({ ...rule, name: "Tier 2 backlog", subjects: ["tier_2"] });
  store.insert(billingSnapshot("e1", "09:30:00", 18), at("09:30:00"));
  store.insert({ event_id: "e2", ts: at("09:30:00"), type: "queue_snapshot", queue_id: "tier_2", tickets_waiting: 20 } as RawEvent, at("09:30:00"));

  runTick(store.db, new Date(at("09:30:00")), (_recipientId, message) => {
    if (message.startsWith("Tier 2")) throw new Error("Slack is down");
  });

  expect(store.db.query("SELECT rules.name, alerts.message FROM alerts JOIN rules ON rules.id = alerts.rule_id ORDER BY alerts.id").all()).toEqual([
    { name: "Billing backlog", message: "Billing backlog · billing: 18 waiting · limit 15" },
    { name: "Tier 2 backlog", message: null },
  ]);
});
