import type { Database } from "bun:sqlite";

export type MetricRow = { subject_id: string; value: number };

/** Metrics only look this far back, so a query never reads all of history. */
const LOOKBACK_DAYS = 60;

// Each metric is SQL that returns (subject_id, value) as of $now, using event time (ts), never arrival order.
// The label is what a person picks from when they set up a rule.
export const METRICS = {
  tickets_waiting: {
    label: "Tickets waiting in a queue",
    sql: `
    SELECT subject_id, value FROM (
      SELECT queue_id AS subject_id, tickets_waiting AS value,
             ROW_NUMBER() OVER (PARTITION BY queue_id ORDER BY ts DESC) AS newest
      FROM queue_snapshots
      WHERE ts <= $now AND ts > $since
    )
    WHERE newest = 1
    ORDER BY subject_id`,
  },
  seconds_over_sla: {
    label: "Seconds a queue's longest wait is over its SLA target (above 0 = breaching)",
    sql: `
    SELECT subject_id, value FROM (
      SELECT queue_id AS subject_id, longest_wait_sec - sla_target_sec AS value,
             ROW_NUMBER() OVER (PARTITION BY queue_id ORDER BY ts DESC) AS newest
      FROM queue_snapshots
      WHERE ts <= $now AND ts > $since
    )
    WHERE newest = 1
    ORDER BY subject_id`,
  },
  seconds_out_of_adherence: {
    label: "Seconds an agent has been out of adherence (0 = in adherence)",
    sql: `
    SELECT subject_id, value FROM (
      SELECT agent_id AS subject_id,
             CASE WHEN in_violation
               THEN unixepoch($now) - unixepoch(COALESCE(violation_started_at, ts)) -- whole seconds
               ELSE 0
             END AS value,
             ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY ts DESC) AS newest
      FROM adherence_checks
      WHERE ts <= $now AND ts > $since
    )
    WHERE newest = 1
    ORDER BY subject_id`,
  },
} as const;

export type MetricName = keyof typeof METRICS;

export function runMetric(db: Database, name: MetricName, now: Date): MetricRow[] {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  return db.query(METRICS[name].sql).all({ $now: toEventTime(now), $since: toEventTime(since) }) as MetricRow[];
}

// Same format as event ts (whole seconds), so the SQL string comparison is correct.
function toEventTime(date: Date): string {
  return date.toISOString(); // the same format the event store saves
}
