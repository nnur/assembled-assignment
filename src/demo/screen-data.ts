// What the demo screen shows, read straight from the database: the rules, recent events, and the alert feed.
import type { Database } from "bun:sqlite";
import { runMetric, type MetricName } from "../rules-engine/metrics.ts";
import { RuleStore, type Rule } from "../rules-engine/rules.ts";

export type ScreenEvent = { time: string; kind: "queue" | "agent" | "adherence"; text: string };
export type RuleStatus = { name: string; condition: string; current: string; recipient: string; firing: boolean };
export type AlertCard = {
  rule: string;
  subject: string;
  recipient: string;
  sent: boolean;
  status: "firing" | "cleared";
  firedAt: string;
  clearedAt: string | null;
};

// How the screen words each metric: in a rule's condition, and for one queue's or agent's value.
const METRIC_TEXT: Record<
  MetricName,
  { subjectKind: "queue" | "agent"; condition: string; value: (subject: string, value: number) => string; threshold: (value: number) => string }
> = {
  tickets_waiting: {
    subjectKind: "queue",
    condition: "tickets waiting",
    value: (subject, value) => `${subject}: ${value} waiting`,
    threshold: String,
  },
  seconds_over_sla: {
    subjectKind: "queue",
    condition: "over SLA by",
    value: (subject, value) =>
      value > 0 ? `${subject}: ${duration(value)} over SLA` : value < 0 ? `${subject}: ${duration(-value)} under SLA` : `${subject}: at SLA`,
    threshold: duration,
  },
  seconds_out_of_adherence: {
    subjectKind: "agent",
    condition: "out of adherence for",
    value: (subject, value) => (value > 0 ? `${subject}: out ${duration(value)}` : `${subject}: in adherence`),
    threshold: duration,
  },
};

/** The newest events up to `now`, described in plain words, oldest first. */
export function recentEvents(db: Database, now: Date, limit: number): ScreenEvent[] {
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

/** Every enabled rule: what it watches, its worst subject right now, and whether its alert is open. */
export function ruleStatuses(db: Database, now: Date): RuleStatus[] {
  const openRuleIds = new Set((db.query("SELECT rule_id FROM alerts WHERE resolved_at IS NULL").all() as { rule_id: number }[]).map((row) => row.rule_id));
  const rules = new RuleStore(db).list();
  const rowsByMetric = new Map([...new Set(rules.map((rule) => rule.metric))].map((metric) => [metric, runMetric(db, metric, now)]));

  return rules.map((rule) => {
    const rows = (rowsByMetric.get(rule.metric) ?? []).filter((row) => rule.subjects.includes(row.subject_id));
    const higherIsWorse = rule.operator === ">" || rule.operator === ">=";
    const worst = rows.reduce<(typeof rows)[number] | undefined>(
      (current, row) => (!current || (higherIsWorse ? row.value > current.value : row.value < current.value) ? row : current),
      undefined,
    );
    return {
      name: rule.name,
      condition: describeCondition(rule),
      current: worst ? describeCurrent(rule, worst.subject_id, worst.value) : "no data yet",
      recipient: rule.recipient_id,
      firing: openRuleIds.has(rule.id),
    };
  });
}

/** One card per alert, newest last: firing or cleared, when it fired and cleared, and whether the recipient was told. */
export function alertCards(db: Database, limit: number): AlertCard[] {
  type Row = { subject_id: string; opened_at: string; resolved_at: string | null; notification_sent_at: string | null; name: string; recipient_id: string };
  const rows = db
    .query(
      `SELECT alerts.subject_id, alerts.opened_at, alerts.resolved_at, alerts.notification_sent_at, rules.name, rules.recipient_id
       FROM alerts JOIN rules ON rules.id = alerts.rule_id
       ORDER BY alerts.opened_at DESC LIMIT $limit`,
    )
    .all({ $limit: limit }) as Row[];
  return rows.reverse().map((row) => ({
    rule: row.name,
    subject: row.subject_id,
    recipient: row.recipient_id,
    sent: row.notification_sent_at !== null,
    status: row.resolved_at ? "cleared" : "firing",
    firedAt: clockTime(row.opened_at),
    clearedAt: row.resolved_at && clockTime(row.resolved_at),
  }));
}

/** For example "agent a_88: out 14m · limit 10m". */
function describeCurrent(rule: Rule, subject: string, value: number): string {
  const text = METRIC_TEXT[rule.metric];
  return `${text.subjectKind} ${text.value(subject, value)} · limit ${text.threshold(rule.threshold)}`;
}

function describeCondition(rule: Rule): string {
  const count = rule.subjects.length;
  const who = count === 1 ? rule.subjects[0] : `${rule.at_least === 1 ? "any" : rule.at_least} of ${count} ${METRIC_TEXT[rule.metric].subjectKind}s`;
  return `${who} ${METRIC_TEXT[rule.metric].condition} ${rule.operator} ${METRIC_TEXT[rule.metric].threshold(rule.threshold)}`;
}

/** Seconds as "45s", "4m", "21m 40s" or "1h 5m". */
function duration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.round(totalSeconds % 60);
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

function clockTime(isoTime: string): string {
  return isoTime.slice(11, 16);
}
