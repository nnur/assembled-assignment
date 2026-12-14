import { SQLiteError, type Database } from "bun:sqlite";
import { METRICS, type MetricName, type MetricRow } from "./metrics.ts";

export const compare = {
  ">": (value: number, threshold: number) => value > threshold,
  ">=": (value: number, threshold: number) => value >= threshold,
  "<": (value: number, threshold: number) => value < threshold,
  "<=": (value: number, threshold: number) => value <= threshold,
};

/** "Tell recipient_id when at least `at_least` of `subjects` have `metric operator threshold`." */
export type Rule = {
  id: number;
  name: string;
  metric: MetricName;
  subjects: string[]; // queue or agent ids
  operator: keyof typeof compare;
  threshold: number;
  at_least: number; // how many subjects must match before it fires
  clear_window_sec: number; // seconds the condition must stay false before the alert resolves
  recipient_id: string;
  enabled: boolean;
  alert_per: "rule" | "subject"; // one alert for the whole rule, or one per matching queue or agent
};

export type NewRule = Omit<Rule, "id">;

/** Saves and loads rules in SQLite. Names are unique. */
export class RuleStore {
  constructor(private db: Database) {} // the rules table comes from migrate

  /** Saves the rule and returns its id, or null if a rule with that name already exists. Any other failure throws. */
  add(rule: NewRule): number | null {
    if (!(rule.metric in METRICS)) throw new Error(`unknown metric: ${rule.metric}`);
    if (!(rule.operator in compare)) throw new Error(`unknown operator: ${rule.operator}`);
    const insert = this.db.query(
      `INSERT INTO rules
         (name, metric, subjects, operator, threshold, at_least, clear_window_sec, recipient_id, enabled, alert_per)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    try {
      const result = insert.run(
        rule.name,
        rule.metric,
        JSON.stringify(rule.subjects),
        rule.operator,
        rule.threshold,
        rule.at_least,
        rule.clear_window_sec,
        rule.recipient_id,
        rule.enabled ? 1 : 0,
        rule.alert_per,
      );
      return Number(result.lastInsertRowid);
    } catch (error) {
      if (error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE") return null; // the only unique column is name
      throw error;
    }
  }

  /** Enabled rules only: the ones the worker checks. */
  list(): Rule[] {
    return (this.db.query("SELECT * FROM rules WHERE enabled = 1 ORDER BY id").all() as RuleRow[]).map(fromRow);
  }

  /** Every rule, turned on or off. */
  listAll(): Rule[] {
    return (this.db.query("SELECT * FROM rules ORDER BY id").all() as RuleRow[]).map(fromRow);
  }

  /** One rule, or null if there is no rule with that id. */
  get(id: number): Rule | null {
    const row = this.db.query("SELECT * FROM rules WHERE id = ?").get(id) as RuleRow | null;
    return row && fromRow(row);
  }

  /**
   * Turns a rule on or off. Turning it off clears its open alerts, so turning it back on starts fresh.
   * Returns false if there is no rule with that id.
   */
  setEnabled(id: number, enabled: boolean, now: Date): boolean {
    return this.db.transaction(() => {
      if (!enabled) this.clearOpenAlerts(id, now);
      return this.db.query("UPDATE rules SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id).changes > 0;
    })();
  }

  /**
   * Replaces every field of a rule. If the condition changed, it clears the rule's open alerts, which were for the old condition.
   * A change to only the name, recipient or clear window keeps them, so the recipient isn't told again.
   */
  update(id: number, rule: NewRule, now: Date): "updated" | "not found" | "name taken" {
    const save = this.db.transaction(() => {
      const before = this.get(id);
      if (!before) return "not found";
      this.db
        .query(
          `UPDATE rules SET name = ?, metric = ?, subjects = ?, operator = ?, threshold = ?, at_least = ?,
             clear_window_sec = ?, recipient_id = ?, enabled = ?, alert_per = ?
           WHERE id = ?`,
        )
        .run(
          rule.name,
          rule.metric,
          JSON.stringify(rule.subjects),
          rule.operator,
          rule.threshold,
          rule.at_least,
          rule.clear_window_sec,
          rule.recipient_id,
          rule.enabled ? 1 : 0,
          rule.alert_per,
          id,
        );
      if (conditionChanged(before, rule)) this.clearOpenAlerts(id, now);
      return "updated";
    });
    try {
      return save();
    } catch (error) {
      if (error instanceof SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE") return "name taken"; // the only unique column is name
      throw error;
    }
  }

  /** Deletes a rule and its alerts, since an alert must belong to a rule that exists. False if there is no such rule. */
  delete(id: number): boolean {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM alerts WHERE rule_id = ?").run(id);
      return this.db.query("DELETE FROM rules WHERE id = ?").run(id).changes > 0;
    })();
  }

  private clearOpenAlerts(ruleId: number, now: Date) {
    this.db.query("UPDATE alerts SET resolved_at = ? WHERE rule_id = ? AND resolved_at IS NULL").run(now.toISOString(), ruleId);
  }
}

/** Besides subjects, the fields that decide whether a rule fires, and for whom an alert opens. */
const CONDITION_FIELDS = ["metric", "operator", "threshold", "at_least", "alert_per", "enabled"] as const;

function conditionChanged(before: NewRule, after: NewRule): boolean {
  const [oldSubjects, newSubjects] = [before.subjects.toSorted(), after.subjects.toSorted()]; // subject order doesn't matter
  const sameSubjects = oldSubjects.length === newSubjects.length && oldSubjects.every((subject, index) => subject === newSubjects[index]);
  return !sameSubjects || CONDITION_FIELDS.some((field) => before[field] !== after[field]);
}

type RuleRow = Omit<Rule, "subjects" | "enabled"> & { subjects: string; enabled: number };

function fromRow(row: RuleRow): Rule {
  return { ...row, subjects: JSON.parse(row.subjects), enabled: row.enabled === 1 };
}

/** Is this rule firing? Keeps the rule's subjects whose metric value passes its condition. */
export function evaluateRule(rule: Rule, rows: MetricRow[]): { firing: boolean; matches: MetricRow[] } {
  const matches = rows.filter(
    (row) => rule.subjects.includes(row.subject_id) && compare[rule.operator](row.value, rule.threshold),
  );
  return { firing: matches.length >= rule.at_least, matches };
}
