import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { migrate } from "../db/migrate.ts";
import { RuleStore } from "../rules-engine/rules.ts";
import { startRulesApi } from "./routes.ts";

let db: Database;
let server: ReturnType<typeof startRulesApi>;
beforeEach(() => {
  db = new Database(":memory:");
  migrate(db);
  server = startRulesApi(db, 0); // port 0 = any free port
});
afterEach(() => server.stop(true));

const call = (method: string, path: string, body?: unknown) =>
  fetch(new URL(path, server.url), { method, body: body === undefined ? undefined : JSON.stringify(body) });

const billingBacklog = {
  name: "Billing backlog",
  metric: "tickets_waiting",
  subjects: ["billing"],
  operator: ">",
  threshold: 15,
  at_least: 1,
  clear_window_sec: 300,
  recipient_id: "lead_1",
  enabled: true,
};

test("GET /metrics lists what a rule can watch", async () => {
  const response = await call("GET", "/metrics");
  const metrics = await response.json();
  expect(metrics.map((metric: { name: string }) => metric.name)).toEqual([
    "tickets_waiting",
    "seconds_over_sla",
    "seconds_out_of_adherence",
    "seconds_on_call",
  ]);
  expect(metrics.map(({ label, subject }: { label: string; subject: string }) => [label, subject])).toEqual([
    ["Tickets waiting", "queue"],
    ["Seconds over SLA", "queue"],
    ["Seconds out of adherence", "agent"],
    ["Seconds on current call", "agent"],
  ]);
});

test("POST /rules saves a rule, and GET /rules lists it with its id", async () => {
  const created = await call("POST", "/rules", billingBacklog);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ id: 1, ...billingBacklog, alert_per: "rule" });

  expect(await (await call("GET", "/rules")).json()).toEqual([{ id: 1, ...billingBacklog, alert_per: "rule" }]);
});

test("POST /rules rejects a rule that doesn't make sense, and says why", async () => {
  const response = await call("POST", "/rules", {
    ...billingBacklog,
    metric: "nope",
    subjects: [],
    threshold: "high",
  });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual([
    "metric must be one of: tickets_waiting, seconds_over_sla, seconds_out_of_adherence, seconds_on_call",
    "subjects must be a non-empty list of queue or agent ids",
    "threshold must be a number",
  ]);
});

test("POST /rules rejects at_least larger than the number of subjects", async () => {
  const response = await call("POST", "/rules", { ...billingBacklog, at_least: 2 });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(["at_least can't be more than the number of subjects"]);
});

test("POST /rules turns a new rule on unless told otherwise", async () => {
  const { enabled, ...withoutEnabled } = billingBacklog;
  expect((await (await call("POST", "/rules", withoutEnabled)).json()).enabled).toBe(true);
});

test("POST /rules gives a rule one alert for the whole rule unless told otherwise", async () => {
  expect((await (await call("POST", "/rules", billingBacklog)).json()).alert_per).toBe("rule");
});

test("POST /rules accepts one alert per subject, and rejects anything else", async () => {
  expect((await (await call("POST", "/rules", { ...billingBacklog, alert_per: "subject" })).json()).alert_per).toBe("subject");
  const response = await call("POST", "/rules", { ...billingBacklog, name: "Other", alert_per: "queue" });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(['alert_per must be "rule" or "subject"']);
});

test("POST /rules rejects the same subject listed twice", async () => {
  const response = await call("POST", "/rules", { ...billingBacklog, subjects: ["billing", "billing"] });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(["subjects must not list the same id twice"]);
});

test("POST /rules rejects a second rule with the same name", async () => {
  await call("POST", "/rules", billingBacklog);
  const response = await call("POST", "/rules", billingBacklog);
  expect(response.status).toBe(409);
});

test("PATCH /rules/:id turns a rule off, so the worker stops checking it", async () => {
  await call("POST", "/rules", billingBacklog);
  const response = await call("PATCH", "/rules/1", { enabled: false });
  expect(response.status).toBe(200);
  expect((await response.json()).enabled).toBe(false);
  expect(new RuleStore(db).list()).toEqual([]);
});

test("PATCH /rules/:id edits only the fields sent, returns the whole rule, and clears its open alerts", async () => {
  await call("POST", "/rules", billingBacklog);
  db.run("INSERT INTO alerts (rule_id, opened_at, last_firing_at) VALUES (1, '2026-05-26T09:30:00Z', '2026-05-26T09:30:00Z')");

  const response = await call("PATCH", "/rules/1", { threshold: 20, recipient_id: "lead_2" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 1, ...billingBacklog, threshold: 20, recipient_id: "lead_2", alert_per: "rule" });
  expect(db.query("SELECT COUNT(*) AS count FROM alerts WHERE resolved_at IS NULL").get()).toEqual({ count: 0 });
});

test("PATCH /rules/:id rejects an edit that makes the rule invalid, says why, and keeps the rule as it was", async () => {
  await call("POST", "/rules", billingBacklog);
  const response = await call("PATCH", "/rules/1", { threshold: "lots" });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(["threshold must be a number"]);
  expect(new RuleStore(db).get(1)?.threshold).toBe(15);
});

test("PATCH /rules/:id to another rule's name is a 409", async () => {
  await call("POST", "/rules", billingBacklog);
  await call("POST", "/rules", { ...billingBacklog, name: "VIP backlog" });
  const response = await call("PATCH", "/rules/1", { name: "VIP backlog" });
  expect(response.status).toBe(409);
  expect((await response.json()).errors).toEqual(['a rule named "VIP backlog" already exists']);
});

test("DELETE /rules/:id removes the rule; an unknown id is a 404", async () => {
  await call("POST", "/rules", billingBacklog);
  expect((await call("DELETE", "/rules/1")).status).toBe(204);
  expect(await (await call("GET", "/rules")).json()).toEqual([]);
  expect((await call("DELETE", "/rules/1")).status).toBe(404);
});

test("GET /rules/firing lists the ids of rules with an open alert", async () => {
  await call("POST", "/rules", billingBacklog);
  await call("POST", "/rules", { ...billingBacklog, name: "Quiet rule" });
  db.run("INSERT INTO alerts (rule_id, opened_at, last_firing_at) VALUES (1, '2026-05-26T09:30:00Z', '2026-05-26T09:30:00Z')");
  db.run("INSERT INTO alerts (rule_id, opened_at, last_firing_at, resolved_at) VALUES (2, '2026-05-26T09:00:00Z', '2026-05-26T09:00:00Z', '2026-05-26T09:10:00Z')");

  expect(await (await call("GET", "/rules/firing")).json()).toEqual([1]);
});

test("GET /events gives the newest events up to now, in plain words, oldest first", async () => {
  const snapshot = db.query(
    "INSERT INTO queue_snapshots (event_id, ts, received_at, queue_id, tickets_waiting, longest_wait_sec, sla_target_sec) VALUES (?, ?, ?, 'billing', ?, 90, 120)",
  );
  snapshot.run("e1", "2026-05-26T09:15:00.000Z", "2026-05-26T09:15:00.000Z", 5);
  snapshot.run("e2", "2026-05-26T09:30:00.000Z", "2026-05-26T09:30:00.000Z", 18);

  const response = await call("GET", "/events");
  expect(response.status).toBe(200);
  expect((await response.json()).events).toEqual([
    { time: "09:15", kind: "queue", text: "billing 5 waiting · wait 90s / 120s SLA" },
    { time: "09:30", kind: "queue", text: "billing 18 waiting · wait 90s / 120s SLA" },
  ]);
});

test("GET /alerts gives each alert as a card: firing or cleared, with its times", async () => {
  await call("POST", "/rules", billingBacklog);
  db.run("INSERT INTO alerts (rule_id, opened_at, last_firing_at, notification_sent_at) VALUES (1, '2026-05-26T09:30:00Z', '2026-05-26T09:30:00Z', '2026-05-26T09:30:00Z')");

  const response = await call("GET", "/alerts");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([
    { rule: "Billing backlog", subject: "", recipient: "lead_1", sent: true, status: "firing", firedAt: "09:30", clearedAt: null },
  ]);
});

test("PATCH /rules/:id that changes nothing keeps the open alert, so the lead isn't told again", async () => {
  await call("POST", "/rules", billingBacklog);
  db.run("INSERT INTO alerts (rule_id, opened_at, last_firing_at) VALUES (1, '2026-05-26T09:30:00Z', '2026-05-26T09:30:00Z')");

  expect((await call("PATCH", "/rules/1", {})).status).toBe(200);
  expect((await call("PATCH", "/rules/1", { threshold: 15 })).status).toBe(200);
  expect(db.query("SELECT COUNT(*) AS count FROM alerts WHERE resolved_at IS NULL").get()).toEqual({ count: 1 });
});

test("PATCH /rules/:id rejects a field a rule doesn't have", async () => {
  await call("POST", "/rules", billingBacklog);
  const response = await call("PATCH", "/rules/1", { thresold: 20 });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(['unknown field: "thresold"']);
});

test("POST /rules rejects a field a rule doesn't have", async () => {
  const response = await call("POST", "/rules", { ...billingBacklog, colour: "red" });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(['unknown field: "colour"']);
});

test("PATCH /rules/:id with a body that isn't a JSON object says so", async () => {
  await call("POST", "/rules", billingBacklog);
  const response = await call("PATCH", "/rules/1", ["threshold", 20]);
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(["the body must be a JSON object with the fields to change"]);
});

test("PATCH /rules/:id for a rule that doesn't exist is a 404", async () => {
  expect((await call("PATCH", "/rules/99", { enabled: false })).status).toBe(404);
});

test("an unknown path is a 404", async () => {
  expect((await call("GET", "/nope")).status).toBe(404);
});

test("POST /rules with a body that isn't a JSON object says so", async () => {
  const response = await fetch(new URL("/rules", server.url), { method: "POST", body: "not json" });
  expect(response.status).toBe(400);
  expect((await response.json()).errors).toEqual(["the body must be a JSON object describing a rule"]);
});

test("POST /rules that fails to save for another reason is a 500 that says so, not a 409", async () => {
  db.run("CREATE TRIGGER broken BEFORE INSERT ON rules BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const response = await call("POST", "/rules", billingBacklog);
  const errorLogged = logged.mock.calls.length > 0;
  logged.mockRestore();

  expect(response.status).toBe(500);
  expect((await response.json()).errors).toEqual(["could not save the rule, please try again"]);
  expect(errorLogged).toBe(true);
});

test("POST /demo/restart asks the demo to restart; without the demo it is a 404", async () => {
  expect((await call("POST", "/demo/restart")).status).toBe(404);

  server.stop(true);
  let restartRequests = 0;
  server = startRulesApi(db, 0, { onRestart: () => restartRequests++ });
  expect((await call("POST", "/demo/restart")).status).toBe(202);
  expect(restartRequests).toBe(1);
});
