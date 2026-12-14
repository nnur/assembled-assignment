import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../db/migrate.ts";
import { EventStore, type RawEvent } from "../db/store.ts";
import { addExampleRules } from "../test-helpers.ts";
import { evaluateRules } from "./evaluate-rules.ts";

function filledDb() {
  const store = new EventStore(":memory:");
  migrate(store.db);
  const events: RawEvent[] = readFileSync("data/events.jsonl", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  for (const event of events) store.insert(event, "2026-05-26T12:00:00Z");

  const rules = addExampleRules(store.db);
  rules.add({ ...rules.list()[0]!, name: "Turned off", enabled: false });
  return store.db;
}

test("a tick checks every enabled rule against the data as of now", () => {
  const { results } = evaluateRules(filledDb(), new Date("2026-05-26T09:30:00.500Z"));
  expect(results.map(({ rule, firing }) => [rule.name, firing])).toEqual([
    ["Billing backlog", true],
    ["Tier 2 backlog", false],
    ["Billing SLA breach", true],
    ["Tier 2 SLA breach", false],
    ["Billing agents out of adherence", false],
    ["Tier 2 agents out of adherence", false],
    ["Billing agents on long calls", false],
    ["Tier 2 agents on long calls", false],
  ]);
  expect(results[0]!.matches).toEqual([{ subject_id: "billing", value: 18 }]);
});
