import type { Database } from "bun:sqlite";
import type { RuleResult } from "../rules-engine/evaluate-rules.ts";
import type { MetricRow } from "../rules-engine/metrics.ts";
import type { Rule } from "../rules-engine/rules.ts";

/** One alert: its id, its rule, and the queue or agent it is about ("" when the alert covers the whole rule). */
export type AlertUpdate = { alertId: number; rule: Rule; subjectId: string; matches: MetricRow[] };

/**
 * Opens an alert when a rule fires, and clears it once it has not fired for the rule's clear window.
 * A rule with alert_per "subject" gets one alert per matching queue or agent, each opening and clearing on its own.
 * Returns the firing alerts that still need a notification, and the alerts that cleared.
 * Each rule is updated in its own transaction: a rule that throws changes nothing, is logged, and the rest still run.
 */
export function updateAlerts(
  db: Database,
  results: RuleResult[],
  now: Date,
): { toNotify: AlertUpdate[]; cleared: AlertUpdate[] } {
  const toNotify: AlertUpdate[] = [];
  const cleared: AlertUpdate[] = [];

  for (const result of results) {
    try {
      const updates = db.transaction(() => updateRuleAlerts(db, result, now))();
      toNotify.push(...updates.toNotify);
      cleared.push(...updates.cleared);
    } catch (error) {
      console.error(now.toISOString(), `rule "${result.rule.name}" failed, skipped this tick:`, error);
    }
  }
  return { toNotify, cleared };
}

function updateRuleAlerts(db: Database, result: RuleResult, now: Date): { toNotify: AlertUpdate[]; cleared: AlertUpdate[] } {
  const toNotify: AlertUpdate[] = [];
  const cleared: AlertUpdate[] = [];
  const firingSubjects = getFiringSubjects(result);
  for (const firing of firingSubjects) {
    const { id, notification_sent_at } = upsertAlert(db, result.rule, firing.subjectId, now);
    if (notification_sent_at === null) toNotify.push({ alertId: id, rule: result.rule, ...firing });
  }
  const firingSubjectIds = new Set(firingSubjects.map((firing) => firing.subjectId));
  for (const open of getOpenAlerts(db, result.rule)) {
    if (firingSubjectIds.has(open.subject_id) || !clearAlert(db, open.id, result.rule, now)) continue;
    cleared.push({ alertId: open.id, rule: result.rule, subjectId: open.subject_id, matches: [] });
  }
  return { toNotify, cleared };
}

/** Call after the message goes out, so later ticks stop asking for it. Saves the message, so the rules page can show it. */
export function markNotified(db: Database, alertId: number, now: Date, message: string): void {
  db.query("UPDATE alerts SET notification_sent_at = $now, message = $message WHERE id = $id").run({
    $id: alertId,
    $now: now.toISOString(),
    $message: message,
  });
}

/** A subject the rule is firing for right now: an agent, a queue, or "" for the whole rule. Each becomes one alert. */
type FiringSubject = { subjectId: string; matches: MetricRow[] };

/** The subjects a rule's result is firing for: none, "" for the whole rule, or each matching subject. */
function getFiringSubjects({ rule, firing, matches }: RuleResult): FiringSubject[] {
  if (!firing) return [];
  if (rule.alert_per === "rule") return [{ subjectId: "", matches }];
  return matches.map((match) => ({ subjectId: match.subject_id, matches: [match] }));
}

/** Opens an alert, or keeps the open one alive. Returns the alert's id and whether it was sent. */
function upsertAlert(db: Database, rule: Rule, subjectId: string, now: Date): { id: number; notification_sent_at: string | null } {
  return db
    .query(
      `INSERT INTO alerts (rule_id, subject_id, first_fired_at, last_fired_at) VALUES ($rule, $subject, $now, $now)
       ON CONFLICT (rule_id, subject_id) WHERE cleared_at IS NULL
       DO UPDATE SET last_fired_at = MAX(last_fired_at, excluded.last_fired_at)
       RETURNING id, notification_sent_at`,
    )
    .get({ $rule: rule.id, $subject: subjectId, $now: now.toISOString() }) as { id: number; notification_sent_at: string | null };
}

/** The rule's open alerts. */
function getOpenAlerts(db: Database, rule: Rule): { id: number; subject_id: string }[] {
  return db.query("SELECT id, subject_id FROM alerts WHERE rule_id = $rule AND cleared_at IS NULL").all({ $rule: rule.id }) as {
    id: number;
    subject_id: string;
  }[];
}

/** Clears the alert if it last fired at least the rule's clear window ago. True if it did. */
function clearAlert(db: Database, alertId: number, rule: Rule, now: Date): boolean {
  const clearedBefore = new Date(now.getTime() - rule.clear_window_sec * 1000);
  return (
    db
      .query("UPDATE alerts SET cleared_at = $now WHERE id = $id AND last_fired_at <= $clearedBefore")
      .run({ $id: alertId, $now: now.toISOString(), $clearedBefore: clearedBefore.toISOString() }).changes > 0
  );
}
