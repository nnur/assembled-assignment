import type { Database } from "bun:sqlite";
import { runMetric, type MetricRow } from "./metrics.ts";
import { evaluateRule, RuleStore, type Rule } from "./rules.ts";

export type RuleResult = { rule: Rule; firing: boolean; matches: MetricRow[] };

/** Checks every enabled rule against the data as of `now`. Runs each metric once, shared by its rules. */
export function evaluateRules(db: Database, now: Date): RuleResult[] {
  const rules = new RuleStore(db).list();
  const results: RuleResult[] = [];

  for (const [metric, rulesForMetric] of Map.groupBy(rules, (rule) => rule.metric)) {
    const rows = runMetric(db, metric, now); // once per metric, shared by its rules
    for (const rule of rulesForMetric) results.push({ rule, ...evaluateRule(rule, rows) });
  }
  return results;
}

