// Replays the whole sample day through the real engine: events arrive in file order, and the
// notification worker ticks once a simulated minute, as the demo does.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "./db/migrate.ts";
import { EventStore, type RawEvent } from "./db/store.ts";
import { runTick } from "./notification-worker/run-tick.ts";
import { addExampleRules } from "./test-helpers.ts";

const MINUTE_MS = 60_000;

/** Each event arrives at its own time, but never before the event ahead of it in the file, like the streamer. */
function eventsWithArrivalTimes(): { event: RawEvent; arrivesAt: number }[] {
  const events: RawEvent[] = readFileSync("data/events.jsonl", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  let previousArrival = 0;
  return events.map((event) => {
    previousArrival = Math.max(previousArrival, Date.parse(event.ts));
    return { event, arrivesAt: previousArrival };
  });
}

function replayDay(send: (recipientId: string, message: string) => void): string[] {
  const store = new EventStore(":memory:");
  migrate(store.db);
  addExampleRules(store.db);
  const arrivals = eventsWithArrivalTimes();
  const timeline: string[] = [];

  let next = 0;
  for (let now = Date.parse("2026-05-26T09:00:00Z"); now <= Date.parse("2026-05-26T10:30:00Z"); now += MINUTE_MS) {
    while (next < arrivals.length && arrivals[next]!.arrivesAt <= now) {
      store.insert(arrivals[next]!.event, new Date(now).toISOString());
      next++;
    }
    const clock = new Date(now).toISOString().slice(11, 16);
    const { failed } = runTick(store.db, new Date(now), (recipientId, message) => {
      send(recipientId, message);
      timeline.push(`${clock} notify ${recipientId} ${message}`);
    });
    for (const { rule } of failed) timeline.push(`${clock} failed ${rule.name}`);
  }
  return timeline;
}

test("the whole sample day: each alert is sent once, to the right lead, and the lead is told when it clears after its window", () => {
  expect(replayDay(() => {})).toEqual([
    "09:30 notify lead_1 Billing backlog: billing at 18",
    "09:30 notify lead_1 Billing SLA breach: billing at 10",
    "09:45 notify lead_2 Tier 2 backlog: tier_2 at 6",
    "09:46 notify lead_1 Billing agents out of adherence: a_19 at 660",
    "10:00 notify lead_2 Tier 2 SLA breach: tier_2 at 20",
    "10:04 notify lead_1 Cleared: Billing backlog",
    "10:11 notify lead_2 Tier 2 agents out of adherence: a_88 at 660",
    "10:15 notify lead_1 Cleared: Billing agents out of adherence (a_19)",
    "10:19 notify lead_2 Cleared: Tier 2 backlog",
    "10:19 notify lead_1 Cleared: Billing SLA breach",
    "10:19 notify lead_2 Cleared: Tier 2 SLA breach",
    // The adherence rules have one alert per agent, so a_23 gets its own alert while a_88's is still open.
    "10:26 notify lead_2 Tier 2 agents out of adherence: a_23 at 630",
  ]);
});

test("a failed send does not stop the other notifications, and is retried on the next tick", () => {
  let failuresLeft = 1;
  const timeline = replayDay((_, message) => {
    if (message.startsWith("Billing backlog") && failuresLeft-- > 0) throw new Error("Slack is down");
  });
  expect(timeline.slice(0, 3)).toEqual([
    "09:30 notify lead_1 Billing SLA breach: billing at 10",
    "09:30 failed Billing backlog",
    "09:31 notify lead_1 Billing backlog: billing at 18",
  ]);
});
