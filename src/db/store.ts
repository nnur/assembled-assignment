import type { Database } from "bun:sqlite";
import { openDatabase } from "./database.ts";

export type RawEvent = {
  event_id: string;
  ts: string; // ISO time the event happened
  type: string;
  [field: string]: unknown;
};

// Event type -> its table, its columns (see schema.sql), and the column naming its queue or agent.
const TABLES: Record<string, { table: string; subject: string; columns: string[] }> = {
  queue_snapshot: {
    table: "queue_snapshots",
    subject: "queue_id",
    columns: [
      "queue_id", "tickets_waiting", "longest_wait_sec", "sla_target_sec",
      "agents_available", "agents_on_call", "volume_last_15m", "volume_forecast_next_15m",
    ],
  },
  agent_state_change: {
    table: "agent_state_changes",
    subject: "agent_id",
    columns: ["agent_id", "queue_ids", "previous_state", "previous_state_duration_sec", "new_state"],
  },
  adherence_check: {
    table: "adherence_checks",
    subject: "agent_id",
    columns: ["agent_id", "queue_ids", "scheduled_state", "actual_state", "in_violation", "violation_started_at"],
  },
};

// Columns holding a time. Saved as UTC ISO text of one fixed format, so comparing them as text is correct.
const TIME_COLUMNS = new Set(["violation_started_at"]);

/** Saves raw events to SQLite. Duplicate event_ids are ignored. Bad events are logged and skipped. */
export class EventStore {
  readonly db: Database;

  constructor(path: string) {
    this.db = openDatabase(path); // tables come from migrate
  }

  insert(event: RawEvent, receivedAt: string): void {
    const spec = TABLES[event.type];
    if (!spec) return console.warn(`skipping unknown event type: ${event.type}`);
    const ts = toUtc(event.ts);
    if (!ts) return console.warn(`skipping event ${event.event_id}: ts is not a valid time`);
    if (event[spec.subject] == null) return console.warn(`skipping event ${event.event_id}: ${spec.subject} is missing`);

    const names = ["event_id", "ts", "received_at", ...spec.columns];
    const values = [
      event.event_id,
      ts,
      toUtc(receivedAt),
      ...spec.columns.map((column) => (TIME_COLUMNS.has(column) && event[column] != null ? toUtc(event[column]) : toSql(event[column]))),
    ];
    this.db
      .query(`INSERT OR IGNORE INTO ${spec.table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...values);
  }
}

/** A time in any ISO form, as UTC ISO text with milliseconds, or null if it isn't a valid time. */
export function toUtc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

function toSql(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "object") return JSON.stringify(value);
  return value as string | number;
}
