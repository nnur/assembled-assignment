import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { startRulesApi } from "../api/routes.ts";
import { migrate } from "../db/migrate.ts";
import { RulesApi } from "./api.ts";

let db: Database;
let server: ReturnType<typeof startRulesApi>;
let api: RulesApi;
beforeEach(() => {
  db = new Database(":memory:");
  migrate(db);
  server = startRulesApi(db, 0);
  api = new RulesApi(server.url.origin);
});
afterEach(() => server.stop(true));

const vipBacklog = {
  name: "VIP backlog",
  metric: "tickets_waiting",
  subjects: ["vip"],
  operator: ">",
  threshold: 0,
  at_least: 1,
  clear_window_sec: 300,
  recipient_id: "lead_3",
  alert_per: "rule",
};

test("adds a rule, then lists it", async () => {
  expect(await api.add(vipBacklog)).toMatchObject({ ok: true, rule: { id: 1, name: "VIP backlog" } });
  expect((await api.list()).map((rule) => rule.name)).toEqual(["VIP backlog"]);
});

test("a rule the API rejects comes back with every problem", async () => {
  expect(await api.add({ ...vipBacklog, threshold: "lots" })).toEqual({ ok: false, errors: ["threshold must be a number"] });
});

test("edits a rule, and turns it off and on", async () => {
  await api.add(vipBacklog);
  expect(await api.edit(1, { threshold: 5 })).toMatchObject({ ok: true, rule: { threshold: 5 } });
  expect(await api.edit(1, { enabled: false })).toMatchObject({ ok: true, rule: { enabled: false } });
});

test("says so when the API isn't running", async () => {
  server.stop(true);
  expect(await api.isRunning()).toBe(false);
});
