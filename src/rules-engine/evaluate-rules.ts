import type { Database } from "bun:sqlite";
import { runMetric, type MetricRow } from "./metrics.ts";
import { evaluateRule, RuleStore, type Rule } from "./rules.ts";

export type RuleResult = { rule: Rule; firing: boolean; matches: MetricRow[] };
export type BrokenRule = { rule: Rule; error: unknown };

/**
 * Checks every enabled rule against the data as of `now`. Runs each metric once, shared by its rules.
 * A metric that throws breaks only its own rules; they are returned in `broken` and the rest still run.
 */
export function evaluateRules(db: Database, now: Date): { results: RuleResult[]; broken: BrokenRule[] } {
  const rules = new RuleStore(db).list();
  const results: RuleResult[] = [];
  const broken: BrokenRule[] = [];

  for (const [metric, rulesForMetric] of Map.groupBy(rules, (rule) => rule.metric)) {
    let rows: MetricRow[];
    try {
      rows = runMetric(db, metric, now); // once per metric, shared by its rules
    } catch (error) {
      for (const rule of rulesForMetric) broken.push({ rule, error });
      continue;
    }
    for (const rule of rulesForMetric) results.push({ rule, ...evaluateRule(rule, rows) });
  }
  return { results, broken };
}

