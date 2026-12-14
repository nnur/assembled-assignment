-- WAL lets the notification ticks read while events are being written.
PRAGMA journal_mode = WAL;

-- One table per event type. Columns mirror the event fields, plus when we received it.

CREATE TABLE IF NOT EXISTS queue_snapshots (
  event_id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  received_at TEXT NOT NULL,
  queue_id,
  tickets_waiting,
  longest_wait_sec,
  sla_target_sec,
  agents_available,
  agents_on_call,
  volume_last_15m,
  volume_forecast_next_15m
);

CREATE TABLE IF NOT EXISTS agent_state_changes (
  event_id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  received_at TEXT NOT NULL,
  agent_id,
  queue_ids,
  previous_state,
  previous_state_duration_sec,
  new_state
);

CREATE TABLE IF NOT EXISTS adherence_checks (
  event_id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  received_at TEXT NOT NULL,
  agent_id,
  queue_ids,
  scheduled_state,
  actual_state,
  in_violation,
  violation_started_at
);

-- Metrics read each queue's or agent's newest row before now; these make that a quick lookup.
CREATE INDEX IF NOT EXISTS queue_snapshots_by_queue_time ON queue_snapshots (queue_id, ts);
CREATE INDEX IF NOT EXISTS adherence_checks_by_agent_time ON adherence_checks (agent_id, ts);
CREATE INDEX IF NOT EXISTS agent_state_changes_by_agent_time ON agent_state_changes (agent_id, ts);

-- Alert rules. Names are unique.
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  metric TEXT NOT NULL,
  subjects TEXT NOT NULL, -- JSON list of queue or agent ids
  operator TEXT NOT NULL,
  threshold REAL NOT NULL,
  at_least INTEGER NOT NULL,
  clear_window_sec INTEGER NOT NULL,
  recipient_id TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  alert_per TEXT NOT NULL DEFAULT 'rule' CHECK (alert_per IN ('rule', 'subject')) -- one alert for the whole rule, or one per queue or agent
);

-- Alerts the notification worker opened. The only memory between ticks.
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES rules(id),
  subject_id TEXT NOT NULL DEFAULT '', -- empty = the whole rule; else the queue or agent id, for rules with alert_per = 'subject'
  first_fired_at TEXT NOT NULL,
  last_fired_at TEXT NOT NULL, -- the clear window counts from here
  notification_sent_at TEXT, -- empty until the message goes out, so a failed send is retried
  message TEXT, -- what the recipient was told, saved when it goes out
  cleared_at TEXT
);
-- At most one open alert per rule and subject, even if two ticks overlap.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_alert_per_subject ON alerts (rule_id, subject_id) WHERE cleared_at IS NULL;
