import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { RuleStore, type NewRule } from "./rules-engine/rules.ts";

/** Adds the example rules from data/rules.json, for tests. The demo adds them through the API. */
export function addExampleRules(db: Database): RuleStore {
  const rules = new RuleStore(db);
  for (const rule of JSON.parse(readFileSync("data/rules.json", "utf8")) as NewRule[]) rules.add(rule);
  return rules;
}
