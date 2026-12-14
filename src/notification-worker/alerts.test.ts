import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { migrate } from "../db/migrate.ts";
import type { Rule } from "../rules-engine/rules.ts";
import { addExampleRules } from "../test-helpers.ts";
import { markNotified, updateAlerts } from "./alerts.ts";

let db: Database;
let billingBacklog: Rule; // one alert for the whole rule; clear window: 300 seconds
let agentsOut: Rule; // one alert per agent; clear window: 300 seconds

beforeEach(() => {
  db = new Database(":memory:");
  migrate(db);
  const rules = addExampleRules(db);
  billingBacklog = rules.list()[0]!;
  const agentsOutId = rules.add({
    name: "Agents out of adherence",
    metric: "seconds_out_of_adherence",
    subjects: ["a_07", "a_19"],
    operator: ">",
    threshold: 600,
    at_least: 1,
    clear_window_sec: 300,
    recipient_id: "lead_1",
    enabled: true,
    alert_per: "subject",
  });
  agentsOut = rules.list().find((rule) => rule.id === agentsOutId)!;
});

const at = (time: string) => new Date(`2026-05-26T${time}Z`);
const tick = (time: string, firing: boolean) =>
  updateAlerts(db, [{ rule: billingBacklog, firing, matches: [] }], at(time));
const names = (alerts: { rule: Rule }[]) => alerts.map(({ rule }) => rule.name);
const tickAgents = (time: string, ...outAgents: string[]) =>
  updateAlerts(
    db,
    [{ rule: agentsOut, firing: outAgents.length > 0, matches: outAgents.map((subject_id) => ({ subject_id, value: 700 })) }],
    at(time),
  );
const subjects = (alerts: { subjectId: string }[]) => alerts.map(({ subjectId }) => subjectId);

test("a firing rule needs a notification once, not every tick", () => {
  const { toNotify } = tick("09:30:00", true);
  expect(names(toNotify)).toEqual(["Billing backlog"]);
  markNotified(db, toNotify[0]!.alertId, at("09:30:00"), "message");
  expect(tick("09:31:00", true).toNotify).toEqual([]);
});

test("if the notification was never marked sent, the next tick asks again", () => {
  tick("09:30:00", true);
  expect(names(tick("09:31:00", true).toNotify)).toEqual(["Billing backlog"]);
});

test("the alert stays open until the rule has stopped firing for its clear window", () => {
  tick("09:30:00", true);
  expect(tick("09:34:59", false).cleared).toEqual([]);
  expect(names(tick("09:35:00", false).cleared)).toEqual(["Billing backlog"]);
});

test("firing again during the clear window starts the window over", () => {
  tick("09:30:00", true);
  tick("09:33:00", true);
  expect(tick("09:35:00", false).cleared).toEqual([]);
  expect(names(tick("09:38:00", false).cleared)).toEqual(["Billing backlog"]);
});

test("after an alert clears, firing again needs a new notification", () => {
  markNotified(db, tick("09:30:00", true).toNotify[0]!.alertId, at("09:30:00"), "message");
  tick("09:35:00", false);
  expect(names(tick("10:00:00", true).toNotify)).toEqual(["Billing backlog"]);
});

test("a rule that never fired has nothing to notify or clear", () => {
  expect(tick("09:30:00", false)).toEqual({ toNotify: [], cleared: [], broken: [] });
});

test("an alert covers the whole rule, so its subject is empty", () => {
  tick("09:30:00", true);
  expect(db.query("SELECT subject_id FROM alerts").all()).toEqual([{ subject_id: "" }]);
});

test("one alert per subject: each agent gets its own notification, naming only that agent", () => {
  const { toNotify } = tickAgents("09:30:00", "a_07", "a_19");
  expect(toNotify.map(({ subjectId, matches }) => ({ subjectId, matched: matches.map((match) => match.subject_id) }))).toEqual([
    { subjectId: "a_07", matched: ["a_07"] },
    { subjectId: "a_19", matched: ["a_19"] },
  ]);
});

test("one alert per subject: a second agent going out is told on its own, the first is not repeated", () => {
  markNotified(db, tickAgents("09:30:00", "a_07").toNotify[0]!.alertId, at("09:30:00"), "message");
  expect(subjects(tickAgents("09:40:00", "a_07", "a_19").toNotify)).toEqual(["a_19"]);
});

test("one alert per subject: each agent's alert clears on its own", () => {
  tickAgents("09:30:00", "a_07", "a_19");
  tickAgents("09:31:00", "a_19");
  expect(tickAgents("09:34:59", "a_19").cleared).toEqual([]);
  expect(subjects(tickAgents("09:35:00", "a_19").cleared)).toEqual(["a_07"]);
  expect(db.query("SELECT subject_id FROM alerts WHERE cleared_at IS NULL").all()).toEqual([{ subject_id: "a_19" }]);
});
