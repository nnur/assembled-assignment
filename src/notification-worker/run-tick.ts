import type { Database } from "bun:sqlite";
import { markNotified, updateAlerts, type AlertUpdate } from "./alerts.ts";
import { evaluateRules } from "../rules-engine/evaluate-rules.ts";

/** `idempotencyKey` is the alert id plus fired or cleared, so the notification service can drop a repeat. */
export type Send = (recipientId: string, message: string, idempotencyKey: string) => void;

/**
 * One full tick: check every rule as of `now`, update alerts, send each notification not yet sent,
 * and tell the recipient about each alert that cleared.
 * A failed send is left unmarked, so the next tick tries it again. A failed clear message is not sent again.
 */
export function runTick(
  db: Database,
  now: Date,
  send: Send,
): { notified: AlertUpdate[]; failed: AlertUpdate[]; cleared: AlertUpdate[]; clearFailed: AlertUpdate[] } {
  const { toNotify, resolved } = updateAlerts(db, evaluateRules(db, now), now);
  const notified: AlertUpdate[] = [];
  const failed: AlertUpdate[] = [];

  for (const alert of toNotify) {
    const { rule, matches } = alert;
    const details = matches.map((match) => `${match.subject_id} at ${match.value}`).join(", ");
    try {
      send(rule.recipient_id, `${rule.name}: ${details}`, `${alert.alertId}-fired`);
    } catch {
      failed.push(alert);
      continue;
    }
    markNotified(db, alert.alertId, now);
    notified.push(alert);
  }

  const clearFailed: AlertUpdate[] = [];
  for (const alert of resolved) {
    const { rule, subjectId } = alert;
    try {
      send(rule.recipient_id, `Cleared: ${rule.name}${subjectId ? ` (${subjectId})` : ""}`, `${alert.alertId}-cleared`);
    } catch {
      clearFailed.push(alert);
    }
  }
  return { notified, failed, cleared: resolved, clearFailed };
}
