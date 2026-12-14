// What the cron runs each tick: check the rules as of the clock, update alerts, send any notification not yet sent, and send clear messages.
import { Clock } from "../clock.ts";
import { DATABASE_PATH, openDatabase } from "../db/database.ts";
import type { AlertUpdate } from "./alerts.ts";
import { runTick } from "./run-tick.ts";

/** A mock notification service: prints instead of sending a real Slack, email or push message. A real one would drop a repeated idempotency key. */
function sendNotificationApi(recipientId: string, message: string, idempotencyKey: string): void {
  console.log(`[notify ${recipientId} key=${idempotencyKey}] ${message}`);
}

const now = Clock.getCurrentDate();
const { failed, clearFailed, broken } = runTick(openDatabase(DATABASE_PATH), now, sendNotificationApi);

/** For example "Billing backlog", or "Billing agents out of adherence (a_19)" for a per-agent alert. */
function alertName(alert: AlertUpdate): string {
  return alert.subjectId ? `${alert.rule.name} (${alert.subjectId})` : alert.rule.name;
}

for (const alert of failed) console.error(now.toISOString(), "send failed, will retry:", alertName(alert));
for (const { rule, error } of broken) console.error(now.toISOString(), `rule "${rule.name}" failed, skipped this tick:`, error);
for (const alert of clearFailed) console.error(now.toISOString(), "clear message failed, not retried:", alertName(alert));
