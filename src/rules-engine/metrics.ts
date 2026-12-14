import type { Database } from "bun:sqlite";

export type MetricRow = { subject_id: string; value: number };

/** Metrics only look this far back, so a query never reads all of history. */
const LOOKBACK_DAYS = 60;

// Each metric is SQL that returns (subject_id, value) as of $now, using event time (ts), never arrival order.
// The label is what a person picks from when they set up a rule. The subject says what the metric is about: a queue or an agent.
export const METRICS = {
  tickets_waiting: {
    label: "Tickets waiting", // in a queue
    subject: "queue",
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
    label: "Seconds over SLA", // how far a queue's longest wait is over its SLA target; above 0 = breaching
    subject: "queue",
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
    label: "Seconds out of adherence", // 0 = in adherence
    subject: "agent",
    // With no violation start on the newest check, it counts from the first check of the current run of out checks:
    // the checks since the agent's last in-adherence check.
    sql: `
    SELECT agent_id AS subject_id,
           CASE WHEN in_violation
             THEN unixepoch($now) - unixepoch(COALESCE(violation_started_at, (
               SELECT MIN(run.ts) FROM adherence_checks run
               WHERE run.agent_id = latest.agent_id AND run.ts <= $now
                 AND run.ts > COALESCE(
                   (SELECT MAX(ok.ts) FROM adherence_checks ok WHERE ok.agent_id = latest.agent_id AND ok.ts <= $now AND NOT ok.in_violation),
                   $since)
             ))) -- whole seconds
             ELSE 0
           END AS value
    FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY ts DESC) AS newest
      FROM adherence_checks
      WHERE ts <= $now AND ts > $since
    ) AS latest
    WHERE newest = 1
    ORDER BY subject_id`,
  },
  seconds_on_call: {
    label: "Seconds on current call", // 0 = not on a call
    subject: "agent",
    sql: `
    SELECT subject_id, value FROM (
      SELECT agent_id AS subject_id,
             CASE WHEN new_state = 'on_call' THEN unixepoch($now) - unixepoch(ts) ELSE 0 END AS value, -- whole seconds
             ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY ts DESC) AS newest
      FROM agent_state_changes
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
