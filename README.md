# Intraday notification system

Rule-based alerts for a support team. A team lead sets up rules like "tell me when billing has more than 15 tickets waiting". A worker checks every rule against a live event stream and sends one notification when a rule starts firing.

## Install and run

You need [Bun](https://bun.sh) 1.4 or later. To install it on a Mac:

```bash
brew install oven-sh/bun/bun
```

Then, in this folder:

```bash
bun install
bun run demo
```

#### Demo (`src/demo.ts`)

The demo runs three services:

1. The rules API (`src/api/server.ts`)
2. Write events (`src/write-events/write-events.ts`)
3. The notification worker (`src/notification-worker/cron.ts`)

It creates the example rules through the API, then opens the rules page (`src/web/`, React with [Pico CSS](https://picocss.com)) at http://localhost:3000. The page lists the rules, with a red dot on each rule that is firing. Below the rules, it shows the newest events and alerts. It refreshes every second.

On the page you can add a rule (the form checks it first, then the API checks it fully) and delete a rule. The Restart button starts the demo over: the clock goes back to the start of the day, and the rules, events and alerts reset.

### Commands

| Command                       | What it does                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `bun run demo`                | Resets the database, then runs the rules API, write events and the notification worker together                          |
| `bun test`                    | Runs the tests, including a replay of the whole sample day through the engine                                            |
| `bun run test:full-run`       | Runs the real API, event writer and notification worker together at 600× speed (about 10 seconds) and checks every alert |
| `bun run typecheck`           | Checks the types                                                                                                         |
| `bun run api`                 | Runs only the rules API                                                                                                  |
| `bun run write-events`        | Resets the database and runs only write events                                                                           |
| `bun run notification-worker` | Runs only the notification worker                                                                                        |

## How it works

### In scope

- **Audience:** mostly focused on team leads and metrics that would be relevant to them. We chose team leads because they monitor day-to-day operations, so they would find the notification system most useful.
- **Rules:** a way to configure rules through an api and check if they should fire
- **Four metrics:** tickets waiting, seconds over SLA, seconds out of adherence, and seconds on the current call
- **Notification worker:** runs every tick, queries rules, checks if they match and fires notifications
- **Event replay** with a simulated clock, so a 90-minute day runs in about 1.5 minutes.

### Out of scope

- **A setting for stale data.** If events stop coming, the newest reading still counts as current, so an open alert stays open.
- **Real notification channels** (Slack, email, push). A mock notifier prints each message instead. The rules page shows who was told, and the messages are in `data/logs/notification-worker.log`.
- **Report notifications** From spec: "A head of support might only want a summary". We decided to focus more on team leads and day to day operations.

### System design

```mermaid
flowchart LR
    stream([Event stream]) -- "events" --> writer[Write events]
    writer -- "write events" --> db[(Database<br/>events, rules, alerts)]
    lead([Team lead]) -- "set up rules" --> api[Rules API]
    api -- "write rules" --> db
    db <-- "read rules, run metrics,<br/>update alerts" --> worker[Notification worker]
    cron[Cron] -- "every tick" --> worker
    worker -- "new alerts" --> notifier[Notification service]

    classDef source fill:#bfe3fb,stroke:#bfe3fb,color:#222
    classDef process fill:#ddd0fb,stroke:#ddd0fb,color:#222
    classDef store fill:#fde0c4,stroke:#fde0c4,color:#222
    classDef out fill:#fcc6ea,stroke:#fcc6ea,color:#222
    classDef timer fill:#fdecbe,stroke:#fdecbe,color:#222
    class stream,lead source
    class writer,worker,api process
    class db store
    class notifier out
    class cron timer
```

| Part                 | In this demo                                | In production                                                                     |
| -------------------- | ------------------------------------------- | --------------------------------------------------------------------------------- |
| Event stream         | `data/events.jsonl`, replayed at 60× speed  | Kafka                                                                             |
| Database             | SQLite                                      | ClickHouse for events and metrics, a production SQL database for rules and alerts |
| Cron                 | Every second, which is one simulated minute | A scheduler that queues one job per group of rules                                |
| Notification service | A mock that prints each message             | Slack, email and push                                                             |

### Data model (`src/db/schema.sql`)

![Data model: event tables, rules and alerts](docs/data-model.svg)

### Parts

#### Clock (`src/clock.ts`)

For the demo, three environment variables simulate the time:

- `SIM_START_AT`: the simulated time when the demo starts. The demo uses `2026-05-26T09:00:00Z`, the time of the first event in `data/events.jsonl`.
- `SIM_SPEED`: how much faster than real time the simulated clock runs. The demo uses `60`, so one real second is one simulated minute.
- `PROCESS_START_TIME`: the real time when the demo started. The simulated time is `SIM_START_AT + (real time now − PROCESS_START_TIME) × SIM_SPEED`. The demo sets it once and passes it to every service, so all their clocks show the same time.

Without `SIM_START_AT`, the clock uses the real time.

If you start `write-events` and `notification-worker` on their own, `PROCESS_START_TIME` is not set, so each one counts from its own start time and their clocks don't match. Use `bun run demo` to keep them in step.

#### Write events (`src/write-events/`)

Simulates how an event stream would write events to the database. It runs as a separate process from the rest of the system. It replays `data/events.jsonl` into SQLite, spaced by each event's timestamp. Each event type has its own table. Each row keeps the time the event happened (`ts`) and the time it arrived (`received_at`). Metrics use the time it happened, but received_at is stored so we know if things are delayed and can set age limits/warnings. Duplicate event IDs are ignored.

#### Notification worker (`src/notification-worker/`)

A simulated cron starts a tick as a separate process every second. If the previous tick is still running, it skips that second, so ticks never overlap. Each tick:

1. Loads every enabled rule.
2. Groups the rules by metric, so each metric query only runs once.
3. Checks each rule against its metric's results.
4. Updates the `alerts` table:
   - A firing rule opens an alert, or keeps its open alert alive. With `alert_per: subject`, each matching queue or agent has its own alert.
   - An alert resolves when it has not fired for `clear_window_sec`. This stops an alert from flapping open and shut.
5. Sends a notification for each open alert that has not been sent yet, then marks it sent.
6. Sends a clear notification for each alert that cleared, for example `Cleared: Billing backlog`. A failed clear notification is logged and not sent again, because the alert is already closed.

Each notification has an idempotency key: the alert ID plus `fired` or `cleared`, for example `42-fired`. The notification service uses it to drop a notification it has already sent.

The alerts table is the memory between ticks. If a tick crashes before it sets notification_sent_at, the next tick sends. A unique index also allows only one open alert per rule and subject.

Notifications go to a mock notifier, which prints them to the console for now.

#### Rules engine (`src/rules-engine/`)

- **Metrics** are SQL queries. Each one returns a subject_id and value per queue or agent, as of a given time.
  - `tickets_waiting`: tickets waiting in each queue.
  - `seconds_over_sla`: each queue's longest wait minus its SLA target. Above 0 means the queue is breaching.
  - `seconds_out_of_adherence`: how long each agent has been out of adherence. 0 means in adherence.
  - `seconds_on_call`: how long each agent has been on their current call. 0 means not on a call. The example rule "Billing agents on long calls" uses it for the spec's "on a single call for over 45 minutes".
- **A rule** says: tell `recipient_id` when at least `at_least` of `subjects` have `metric operator threshold`. For example: tell `lead_1` when `billing` has `tickets_waiting > 15`.
- **`alert_per`** sets how many alerts a rule makes:
  - `rule` (the default): one alert for the whole rule. Its message lists every match.
  - `subject`: one alert per matching queue or agent. Each one opens, notifies and clears on its own. The example adherence rules use this, so a second agent going out of adherence gets its own message.

#### Rules API (`src/api/`)

| Request            | What it does                                                                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /metrics`     | Lists the metrics a rule can use                                                                                                                                                                                                                                                                  |
| `GET /rules`       | Lists every rule                                                                                                                                                                                                                                                                                  |
| `GET /rules/firing`| Lists the ids of rules with an open alert, for the rules page                                                                                                                                                                                                                                     |
| `POST /rules`      | Creates a rule. Returns 400 with every problem found, 409 if the name is taken, or 500 if it could not be saved                                                                                                                                                                                   |
| `PATCH /rules/:id` | Changes only the fields sent, for example `{"threshold": 20}` or `{"enabled": false}`. If the condition changes (metric, subjects, operator, threshold, `at_least`, `alert_per`, or turning it off), its open alerts clear. A field a rule doesn't have is a 400. Same errors as `POST`, plus 404 |
| `DELETE /rules/:id`| Deletes a rule and its alerts. 404 if there is no such rule                                                                                                                                                                                                                                       |
| `GET /events`      | The newest events up to the simulated time now, for the rules page                                                                                                                                                                                                                                |
| `GET /alerts`      | The newest alerts, firing or cleared, for the rules page                                                                                                                                                                                                                                          |
| `POST /demo/restart`| Starts the demo over. Only under `bun run demo`; otherwise 404                                                                                                                                                                                                                                    |

The API checks that a rule makes sense. The engine runs any valid rule.

## Production and scaling

The demo runs on one machine with SQLite. For thousands of customers and millions of events a day, we would change these parts:

```mermaid
flowchart LR
    sources([Event sources]) -- "events" --> eventQueue[[Event queue<br/>Kafka]]
    eventQueue --> ingest[Ingest workers<br/>batch writes]
    ingest --> clickhouse[(ClickHouse<br/>events + latest metrics)]

    lead([Team lead]) -- "set up rules" --> api[Rules API]
    api --> postgres[(SQL database<br/>rules, alerts)]

    scheduler[Scheduler] -- "every tick:<br/>one job per rule group" --> jobQueue[[Job queue<br/>Kafka]]
    jobQueue --> workers[Notification workers<br/>many, stateless]
    workers -- "read metrics" --> clickhouse
    workers <-- "read rules,<br/>update alerts" --> postgres
    workers -- "new alerts" --> notify[Notification service]
    notify --> channels([Slack, email, push])

    classDef source fill:#bfe3fb,stroke:#bfe3fb,color:#222
    classDef process fill:#ddd0fb,stroke:#ddd0fb,color:#222
    classDef store fill:#fde0c4,stroke:#fde0c4,color:#222
    classDef out fill:#fcc6ea,stroke:#fcc6ea,color:#222
    classDef timer fill:#fdecbe,stroke:#fdecbe,color:#222
    class sources,lead source
    class ingest,api,workers process
    class clickhouse,postgres,eventQueue,jobQueue store
    class notify,channels out
    class scheduler timer
```

- **Taking in events:** events could arrive on Kafka. Workers read from the queue and write events in batches, so a burst of events or a slow database does not lose data.
- **Events and metrics:** store events in ClickHouse. Materialized views keep each metric up to date as events arrive, for example one row per queue with its latest values. Ticks then read a small, current table instead of searching history.
- **Scheduler:** every tick, the scheduler groups the enabled rules by metric and puts one job per group onto a queue to paralelize by rule group. All rules in a group read the same metric view, so each job queries that view once and checks every rule in the group against the result. This is how the demo's tick already works, split into jobs.
- **Notification workers:** a pool of stateless notification workers takes jobs from the queue and runs them in parallel. The worker saves an alert and calls the notification service.
- **Duplicate notifications:** the unique index on open alerts stops duplicate alerts. The demo's cron skips a tick while the last one runs, but that only works in one process. With many workers, two could send the same notification, or a worker could send and then crash before it marks the alert sent, so the next tick sends again. So sending is at least once, and the notification service drops repeats by the idempotency key.
- **Avoiding noise:** to avoid noise, notifications would be grouped by subject when they are shown to the lead. For example, the billing backlog and billing SLA notifications at 9:30 would show as one billing notification.
- **Notifications service:** replace the mock notifier with Slack, email and push. It takes an idempotency key so it doesn't send duplicate notifications.
- **Rules and alerts:** store them in a production SQL database. They are small, and they need transactions and the unique index on open alerts.

## AI use

I used Claude Opus 5.5. I directed the design of each component of the system. The process:

1. **Discuss and plan.** I described the high level plan and discussed with Claude until the plan was refined. I split up the work into many parts.
2. **Build in small parts.** Claude carried out the plan one small piece at a time. For each part I reviewed the code, asked for changes and made sure it was working against tests that were red first.
3. **Test.** Each piece came with tests. The end-to-end tests replay the whole sample day and check every notification. I also used a separate Claude review of the whole codebase to find bugs, and checked each finding before fixing it.
