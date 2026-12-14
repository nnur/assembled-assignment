import type { Database } from "bun:sqlite";
import { markNotified, updateAlerts, type AlertUpdate } from "./alerts.ts";
import { evaluateRules, type BrokenRule } from "../rules-engine/evaluate-rules.ts";
import { METRIC_TEXT } from "../rules-engine/metric-text.ts";

/** What the recipient is told when an alert clears. */
export function clearedMessage(ruleName: string, subjectId: string): string {
  return `Cleared: ${ruleName}${subjectId ? ` (${subjectId})` : ""}`;
}

/** `idempotencyKey` is the alert id plus fired or cleared, so the notification service can drop a repeat. */
export type Send = (recipientId: string, message: string, idempotencyKey: string) => void;

/**
 * One full tick: check every rule as of `now`, update alerts, send each notification not yet sent,
 * and tell the recipient about each alert that cleared.
 * A failed send is left unmarked, so the next tick tries it again. A failed clear message is not sent again.
 * A rule whose metric fails is returned in `broken`; a rule whose alerts fail to update is logged. Every other rule still runs.
 */
export function runTick(
  db: Database,
  now: Date,
  send: Send,
): { notified: AlertUpdate[]; failed: AlertUpdate[]; cleared: AlertUpdate[]; clearFailed: AlertUpdate[]; broken: BrokenRule[] } {
  const evaluated = evaluateRules(db, now);
  const { toNotify, cleared } = updateAlerts(db, evaluated.results, now);
  const notified: AlertUpdate[] = [];
  const failed: AlertUpdate[] = [];

  for (const alert of toNotify) {
    const { rule, matches } = alert;
    const text = METRIC_TEXT[rule.metric];
    const details = matches.map((match) => text.value(match.subject_id, match.value)).join(", ");
    const message = `${rule.name} · ${details} · limit ${text.threshold(rule.threshold)}`;
    try {
      send(rule.recipient_id, message, `${alert.alertId}-fired`);
    } catch {
      failed.push(alert);
      continue;
    }
    markNotified(db, alert.alertId, now, message);
    notified.push(alert);
  }

  const clearFailed: AlertUpdate[] = [];
  for (const alert of cleared) {
    const { rule, subjectId } = alert;
    try {
      send(rule.recipient_id, clearedMessage(rule.name, subjectId), `${alert.alertId}-cleared`);
    } catch {
      clearFailed.push(alert);
    }
  }
  return { notified, failed, cleared, clearFailed, broken: evaluated.broken };
}
