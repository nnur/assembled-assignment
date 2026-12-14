// What the rules page shows under the rules, read straight from the database: recent events and the notifications sent.
import type { Database } from "bun:sqlite";
import { clearedMessage } from "../notification-worker/run-tick.ts";

export type FeedEvent = { time: string; kind: "queue" | "agent" | "adherence"; text: string };
/** One message sent: when an alert fired, or when it cleared. */
export type SentNotification = {
  status: "fired" | "cleared";
  rule: string;
  subject: string; // the queue or agent, for a rule with one alert per subject; else empty
  message: string;
  recipient: string;
  sentAt: string;
};

/** The newest events up to `now`, described in plain words, oldest first. */
export function recentEvents(db: Database, now: Date, limit: number): FeedEvent[] {
  const params = { $now: now.toISOString(), $limit: limit };
  type Row = Record<string, string | number | null> & { ts: string; event_id: string };
  const newest = (table: string) =>
    db.query(`SELECT * FROM ${table} WHERE ts <= $now ORDER BY ts DESC, event_id DESC LIMIT $limit`).all(params) as Row[];

  const events = [
    ...newest("queue_snapshots").map((row) => ({ row, kind: "queue" as const, text: `${row.queue_id} ${row.tickets_waiting} waiting · wait ${row.longest_wait_sec}s / ${row.sla_target_sec}s SLA` })),
    ...newest("agent_state_changes").map((row) => ({ row, kind: "agent" as const, text: `${row.agent_id} ${row.previous_state ?? "offline"} → ${row.new_state}` })),
    ...newest("adherence_checks").map((row) => ({
      row,
      kind: "adherence" as const,
      text: row.in_violation ? `${row.agent_id} out: ${row.actual_state}, should be ${row.scheduled_state}` : `${row.agent_id} in adherence`,
    })),
  ];
  return events
    .sort((first, second) => first.row.ts.localeCompare(second.row.ts) || first.row.event_id.localeCompare(second.row.event_id))
    .slice(-limit)
    .map(({ row, kind, text }) => ({ time: clockTime(row.ts), kind, text }));
}

/**
 * The newest messages sent, oldest first: one when an alert fired (once it went out) and one when it cleared.
 * The cleared message is not saved, so it is rebuilt the way the notification worker words it.
 */
export function sentNotifications(db: Database, limit: number): SentNotification[] {
  type Row = { subject_id: string; notification_sent_at: string | null; message: string | null; cleared_at: string | null; name: string; recipient_id: string };
  const rows = db
    .query(
      `SELECT alerts.subject_id, alerts.notification_sent_at, alerts.message, alerts.cleared_at, rules.name, rules.recipient_id
       FROM alerts JOIN rules ON rules.id = alerts.rule_id
       WHERE alerts.notification_sent_at IS NOT NULL OR alerts.cleared_at IS NOT NULL
       ORDER BY COALESCE(alerts.cleared_at, alerts.notification_sent_at) DESC LIMIT $limit`, // each of the newest messages belongs to one of the newest alerts
    )
    .all({ $limit: limit }) as Row[];

  const notifications: (SentNotification & { sentAtIso: string })[] = [];
  for (const row of rows) {
    const common = { rule: row.name, subject: row.subject_id, recipient: row.recipient_id };
    if (row.notification_sent_at) {
      notifications.push({ ...common, status: "fired", message: row.message ?? "", sentAt: clockTime(row.notification_sent_at), sentAtIso: row.notification_sent_at });
    }
    if (row.cleared_at) {
      notifications.push({ ...common, status: "cleared", message: clearedMessage(row.name, row.subject_id), sentAt: clockTime(row.cleared_at), sentAtIso: row.cleared_at });
    }
  }
  return notifications
    .sort((first, second) => first.sentAtIso.localeCompare(second.sentAtIso))
    .slice(-limit)
    .map(({ sentAtIso: _, ...notification }) => notification);
}

function clockTime(isoTime: string): string {
  return isoTime.slice(11, 16);
}
