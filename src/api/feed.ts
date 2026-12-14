// What the rules page shows under the rules, read straight from the database: recent events and the alerts.
import type { Database } from "bun:sqlite";

export type FeedEvent = { time: string; kind: "queue" | "agent" | "adherence"; text: string };
export type AlertCard = {
  rule: string;
  subject: string;
  recipient: string;
  sent: boolean;
  status: "firing" | "cleared";
  firedAt: string;
  clearedAt: string | null;
  message: string | null; // what the recipient was told; empty until it is sent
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

/** One card per alert, newest last: firing or cleared, when it fired and cleared, and whether the recipient was told. */
export function alertCards(db: Database, limit: number): AlertCard[] {
  type Row = {
    subject_id: string;
    first_fired_at: string;
    cleared_at: string | null;
    notification_sent_at: string | null;
    message: string | null;
    name: string;
    recipient_id: string;
  };
  const rows = db
    .query(
      `SELECT alerts.subject_id, alerts.first_fired_at, alerts.cleared_at, alerts.notification_sent_at, alerts.message, rules.name, rules.recipient_id
       FROM alerts JOIN rules ON rules.id = alerts.rule_id
       ORDER BY alerts.first_fired_at DESC LIMIT $limit`,
    )
    .all({ $limit: limit }) as Row[];
  return rows.reverse().map((row) => ({
    rule: row.name,
    subject: row.subject_id,
    recipient: row.recipient_id,
    sent: row.notification_sent_at !== null,
    status: row.cleared_at ? "cleared" : "firing",
    firedAt: clockTime(row.first_fired_at),
    clearedAt: row.cleared_at && clockTime(row.cleared_at),
    message: row.message,
  }));
}

function clockTime(isoTime: string): string {
  return isoTime.slice(11, 16);
}
