import type { Database } from "bun:sqlite";
import type { BrokenRule, RuleResult } from "../rules-engine/evaluate-rules.ts";
import type { MetricRow } from "../rules-engine/metrics.ts";
import type { Rule } from "../rules-engine/rules.ts";

/** One alert: its id, its rule, and the queue or agent it is about ("" when the alert covers the whole rule). */
export type AlertUpdate = { alertId: number; rule: Rule; subjectId: string; matches: MetricRow[] };

/**
 * Opens an alert when a rule fires, and clears it once it has not fired for the rule's clear window.
 * A rule with alert_per "subject" gets one alert per matching queue or agent, each opening and clearing on its own.
 * Returns the firing alerts that still need a notification, and the alerts that cleared.
 * Each rule is updated in its own transaction: a rule that throws changes nothing, is returned in `broken`, and the rest still run.
 */
export function updateAlerts(
  db: Database,
  results: RuleResult[],
  now: Date,
): { toNotify: AlertUpdate[]; resolved: AlertUpdate[]; broken: BrokenRule[] } {
  const toNotify: AlertUpdate[] = [];
  const resolved: AlertUpdate[] = [];
  const broken: BrokenRule[] = [];

  for (const result of results) {
    try {
      const updates = db.transaction(() => updateRuleAlerts(db, result, now))();
      toNotify.push(...updates.toNotify);
      resolved.push(...updates.resolved);
    } catch (error) {
      broken.push({ rule: result.rule, error });
    }
  }
  return { toNotify, resolved, broken };
}

function updateRuleAlerts(db: Database, result: RuleResult, now: Date): { toNotify: AlertUpdate[]; resolved: AlertUpdate[] } {
  const toNotify: AlertUpdate[] = [];
  const resolved: AlertUpdate[] = [];
  const firing = firingAlerts(result);
  for (const alert of firing) {
    const { id, notification_sent_at } = openAlert(db, result.rule, alert.subjectId, now);
    if (notification_sent_at === null) toNotify.push({ alertId: id, rule: result.rule, ...alert });
  }
  const firingSubjects = new Set(firing.map((alert) => alert.subjectId));
  for (const open of openAlerts(db, result.rule)) {
    if (firingSubjects.has(open.subject_id) || !resolveAlert(db, open.id, result.rule, now)) continue;
    resolved.push({ alertId: open.id, rule: result.rule, subjectId: open.subject_id, matches: [] });
  }
  return { toNotify, resolved };
}

/** Call after the message goes out, so later ticks stop asking for it. */
export function markNotified(db: Database, alertId: number, now: Date): void {
  db.query("UPDATE alerts SET notification_sent_at = $now WHERE id = $id").run({ $id: alertId, $now: now.toISOString() });
}

/** The alerts a rule's result keeps firing: none, one for the whole rule, or one per matching subject. */
function firingAlerts({ rule, firing, matches }: RuleResult): { subjectId: string; matches: MetricRow[] }[] {
  if (!firing) return [];
  if (rule.alert_per === "rule") return [{ subjectId: "", matches }];
  return matches.map((match) => ({ subjectId: match.subject_id, matches: [match] }));
}

/** Opens an alert, or keeps the open one alive. Returns the alert's id and whether it was sent. */
function openAlert(db: Database, rule: Rule, subjectId: string, now: Date): { id: number; notification_sent_at: string | null } {
  return db
    .query(
      `INSERT INTO alerts (rule_id, subject_id, opened_at, last_firing_at) VALUES ($rule, $subject, $now, $now)
       ON CONFLICT (rule_id, subject_id) WHERE resolved_at IS NULL
       DO UPDATE SET last_firing_at = MAX(last_firing_at, excluded.last_firing_at)
       RETURNING id, notification_sent_at`,
    )
    .get({ $rule: rule.id, $subject: subjectId, $now: now.toISOString() }) as { id: number; notification_sent_at: string | null };
}

/** The rule's open alerts. */
function openAlerts(db: Database, rule: Rule): { id: number; subject_id: string }[] {
  return db.query("SELECT id, subject_id FROM alerts WHERE rule_id = $rule AND resolved_at IS NULL").all({ $rule: rule.id }) as {
    id: number;
    subject_id: string;
  }[];
}

/** Resolves the alert if it last fired at least the rule's clear window ago. True if it did. */
function resolveAlert(db: Database, alertId: number, rule: Rule, now: Date): boolean {
  const clearedBefore = new Date(now.getTime() - rule.clear_window_sec * 1000);
  return (
    db
      .query("UPDATE alerts SET resolved_at = $now WHERE id = $id AND last_firing_at <= $clearedBefore")
      .run({ $id: alertId, $now: now.toISOString(), $clearedBefore: clearedBefore.toISOString() }).changes > 0
  );
}
