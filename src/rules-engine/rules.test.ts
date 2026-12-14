import { expect, test } from "bun:test";
import { evaluateRule, RuleStore, type Rule } from "./rules.ts";
import { runMetric } from "./metrics.ts";
import { migrate } from "../db/migrate.ts";
import { EventStore } from "../db/store.ts";

let n = 0;
function snapshot(queue_id: string, ts: string, tickets_waiting: number) {
  return { event_id: `e${n++}`, type: "queue_snapshot", ts: `2026-05-26T${ts}Z`, queue_id, tickets_waiting };
}

const store = new EventStore(":memory:");
migrate(store.db);

function emptyDb() {
  const db = new EventStore(":memory:").db;
  migrate(db);
  return db;
}
for (const e of [
  snapshot("billing", "09:00:00", 5),
  snapshot("billing", "09:15:00", 18),
  snapshot("vip", "09:15:00", 2),
]) store.insert(e, "2026-05-26T12:00:00Z");

const rowsAt = (time: string) => runMetric(store.db, "tickets_waiting", new Date(time));

const billingBacklog: Rule = {
  id: 1,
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
};

test("fires when a chosen queue is over the threshold", () => {
  expect(evaluateRule(billingBacklog, rowsAt("2026-05-26T09:30:00Z"))).toEqual({
    firing: true,
    matches: [{ subject_id: "billing", value: 18 }],
  });
});

test("does not fire before the queue goes over", () => {
  expect(evaluateRule(billingBacklog, rowsAt("2026-05-26T09:10:00Z"))).toEqual({ firing: false, matches: [] });
});

test("only looks at the queues the rule names", () => {
  const vipBacklog: Rule = { ...billingBacklog, subjects: ["vip"] };
  expect(evaluateRule(vipBacklog, rowsAt("2026-05-26T09:30:00Z")).firing).toBe(false);
});

test("the rule chooses the operator", () => {
  const quietQueues: Rule = { ...billingBacklog, subjects: ["billing", "vip"], operator: "<", threshold: 5 };
  expect(evaluateRule(quietQueues, rowsAt("2026-05-26T09:30:00Z")).matches).toEqual([{ subject_id: "vip", value: 2 }]);
});

test("fires only when at least the rule's number of subjects match", () => {
  const twoOverTen: Rule = { ...billingBacklog, subjects: ["billing", "vip"], threshold: 10, at_least: 2 };
  expect(evaluateRule(twoOverTen, rowsAt("2026-05-26T09:30:00Z")).firing).toBe(false);
  expect(evaluateRule({ ...twoOverTen, threshold: 1 }, rowsAt("2026-05-26T09:30:00Z")).firing).toBe(true);
});

test("rules table: add a rule, then list it back with its id", () => {
  const rules = new RuleStore(emptyDb());
  const { id, ...newRule } = billingBacklog;
  rules.add(newRule);
  expect(rules.list()).toEqual([{ ...newRule, id: 1 }]);
});

test("rules table: disabled rules are not listed", () => {
  const rules = new RuleStore(emptyDb());
  const { id, ...newRule } = billingBacklog;
  rules.add({ ...newRule, enabled: false });
  expect(rules.list()).toEqual([]);
});

test("rules table: rejects an unknown metric", () => {
  const rules = new RuleStore(emptyDb());
  const { id, ...newRule } = billingBacklog;
  expect(() => rules.add({ ...newRule, metric: "nope" as Rule["metric"] })).toThrow("unknown metric: nope");
});

test("rules table: a second rule with the same name is not added", () => {
  const rules = new RuleStore(emptyDb());
  const { id, ...newRule } = billingBacklog;
  expect(rules.add(newRule)).toBe(1);
  expect(rules.add(newRule)).toBeNull();
  expect(rules.listAll()).toHaveLength(1);
});

test("rules table: turning a rule off clears its open alerts", () => {
  const db = emptyDb();
  const rules = new RuleStore(db);
  const id = rules.add(billingBacklog)!;
  db.query("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (?, ?, ?)").run(id, "2026-05-26T09:00:00Z", "2026-05-26T09:00:00Z");

  expect(rules.setEnabled(id, false, new Date("2026-05-26T09:10:00Z"))).toBe(true);
  expect(db.query("SELECT cleared_at FROM alerts").all()).toEqual([{ cleared_at: "2026-05-26T09:10:00.000Z" }]);
});

test("rules table: a save that fails for a reason other than a taken name throws, instead of looking like a duplicate", () => {
  const rules = new RuleStore(emptyDb());
  expect(() => rules.add({ ...billingBacklog, alert_per: "queue" as Rule["alert_per"] })).toThrow("CHECK constraint failed");
});

test("rules table: get one rule by id, or null if there is none", () => {
  const rules = new RuleStore(emptyDb());
  const id = rules.add(billingBacklog)!;
  expect(rules.get(id)).toEqual({ ...billingBacklog, id });
  expect(rules.get(99)).toBeNull();
});

test("rules table: editing a rule saves every field and clears its open alerts", () => {
  const db = emptyDb();
  const rules = new RuleStore(db);
  const id = rules.add(billingBacklog)!;
  db.query("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (?, ?, ?)").run(id, "2026-05-26T09:00:00Z", "2026-05-26T09:00:00Z");

  const { id: _, ...edited } = { ...billingBacklog, threshold: 20, subjects: ["billing", "vip"] };
  expect(rules.update(id, edited, new Date("2026-05-26T09:10:00Z"))).toBe("updated");
  expect(rules.get(id)).toEqual({ ...edited, id });
  expect(db.query("SELECT cleared_at FROM alerts").all()).toEqual([{ cleared_at: "2026-05-26T09:10:00.000Z" }]);
});

test("rules table: editing a rule to another rule's name, or a rule that doesn't exist, changes nothing", () => {
  const rules = new RuleStore(emptyDb());
  const id = rules.add(billingBacklog)!;
  rules.add({ ...billingBacklog, name: "VIP backlog" });
  const { id: _, ...rule } = billingBacklog;
  const now = new Date("2026-05-26T09:10:00Z");

  expect(rules.update(id, { ...rule, name: "VIP backlog" }, now)).toBe("name taken");
  expect(rules.get(id)?.name).toBe("Billing backlog");
  expect(rules.update(99, rule, now)).toBe("not found");
});

test("rules table: an edit that doesn't change the condition keeps the open alerts", () => {
  const db = emptyDb();
  const rules = new RuleStore(db);
  const id = rules.add(billingBacklog)!;
  db.query("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (?, ?, ?)").run(id, "2026-05-26T09:00:00Z", "2026-05-26T09:00:00Z");

  const { id: _, ...rule } = billingBacklog;
  const now = new Date("2026-05-26T09:10:00Z");
  expect(rules.update(id, rule, now)).toBe("updated");
  expect(rules.update(id, { ...rule, name: "Billing queue backlog", recipient_id: "lead_9", clear_window_sec: 600 }, now)).toBe("updated");
  expect(db.query("SELECT cleared_at FROM alerts").all()).toEqual([{ cleared_at: null }]);
});

test("rules table: listing the same subjects in another order keeps the open alerts", () => {
  const db = emptyDb();
  const rules = new RuleStore(db);
  const { id: _, ...rule } = billingBacklog;
  const id = rules.add({ ...rule, subjects: ["billing", "vip"] })!;
  db.query("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (?, ?, ?)").run(id, "2026-05-26T09:00:00Z", "2026-05-26T09:00:00Z");

  expect(rules.update(id, { ...rule, subjects: ["vip", "billing"] }, new Date("2026-05-26T09:10:00Z"))).toBe("updated");
  expect(db.query("SELECT cleared_at FROM alerts").all()).toEqual([{ cleared_at: null }]);
});

test("rules table: deleting a rule removes it and its alerts, and an unknown id changes nothing", () => {
  const db = emptyDb();
  const rules = new RuleStore(db);
  const { id: _, ...rule } = billingBacklog;
  const id = rules.add(rule)!;
  const otherId = rules.add({ ...rule, name: "Other" })!;
  const openAlert = db.query("INSERT INTO alerts (rule_id, first_fired_at, last_fired_at) VALUES (?, '2026-05-26T09:00:00Z', '2026-05-26T09:00:00Z')");
  openAlert.run(id);
  openAlert.run(otherId);

  expect(rules.delete(id)).toBe(true);
  expect(rules.delete(999)).toBe(false);
  expect(rules.listAll().map((kept) => kept.name)).toEqual(["Other"]);
  expect(db.query("SELECT rule_id FROM alerts").all()).toEqual([{ rule_id: otherId }]);
});
