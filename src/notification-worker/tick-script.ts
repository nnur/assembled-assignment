// What the cron runs each tick: check the rules as of the clock, update alerts, send any notification not yet sent, and send clear messages.
import { Clock } from "../clock.ts";
import { DATABASE_PATH, openDatabase } from "../db/database.ts";
import { sendNotification } from "./mock-notifier.ts";
import { runTick } from "./run-tick.ts";

const now = Clock.getCurrentDate();
const { failed, clearFailed, broken } = runTick(openDatabase(DATABASE_PATH), now, sendNotification);

const describe = ({ rule, subjectId }: { rule: { name: string }; subjectId: string }) => (subjectId ? `${rule.name} (${subjectId})` : rule.name);
for (const alert of failed) console.error(now.toISOString(), "send failed, will retry:", describe(alert));
for (const { rule, error } of broken) console.error(now.toISOString(), `rule "${rule.name}" failed, skipped this tick:`, error);
for (const alert of clearFailed) console.error(now.toISOString(), "clear message failed, not retried:", describe(alert));
