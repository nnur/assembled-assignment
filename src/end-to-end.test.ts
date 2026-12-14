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
    "09:30 notify lead_1 Billing backlog · billing: 18 waiting · limit 15",
    "09:30 notify lead_1 Billing SLA breach · billing: 10s over SLA · limit 0s",
    "09:45 notify lead_2 Tier 2 backlog · tier_2: 6 waiting · limit 5",
    "09:46 notify lead_1 Billing agents out of adherence · a_19: out 11m · limit 10m",
    // a_11 (tier 2) has been on one call since 09:10.
    "09:56 notify lead_2 Tier 2 agents on long calls · a_11: on a call 46m · limit 45m",
    "10:00 notify lead_2 Tier 2 SLA breach · tier_2: 20s over SLA · limit 0s",
    "10:04 notify lead_1 Cleared: Billing backlog",
    "10:11 notify lead_2 Tier 2 agents out of adherence · a_88: out 11m · limit 10m",
    "10:11 notify lead_1 Billing agents on long calls · a_07: on a call 46m · limit 45m",
    "10:15 notify lead_1 Cleared: Billing agents out of adherence (a_19)",
    "10:16 notify lead_1 Billing agents on long calls · a_31: on a call 46m · limit 45m",
    "10:19 notify lead_2 Cleared: Tier 2 backlog",
    "10:19 notify lead_1 Cleared: Billing SLA breach",
    "10:19 notify lead_2 Cleared: Tier 2 SLA breach",
    // a_11's call ended at 10:20; its alert last fired at 10:19.
    "10:24 notify lead_2 Cleared: Tier 2 agents on long calls (a_11)",
    // The adherence rules have one alert per agent, so a_23 gets its own alert while a_88's is still open.
    "10:26 notify lead_2 Tier 2 agents out of adherence · a_23: out 10m 30s · limit 10m",
    // a_31's call ended at 10:25; its alert clears once the 5-minute clear window has passed since it last fired at 10:24.
    "10:29 notify lead_1 Cleared: Billing agents on long calls (a_31)",
  ]);
});

test("a failed send does not stop the other notifications, and is retried on the next tick", () => {
  let failuresLeft = 1;
  const timeline = replayDay((_, message) => {
    if (message.startsWith("Billing backlog") && failuresLeft-- > 0) throw new Error("Slack is down");
  });
  expect(timeline.slice(0, 3)).toEqual([
    "09:30 notify lead_1 Billing SLA breach · billing: 10s over SLA · limit 0s",
    "09:30 failed Billing backlog",
    "09:31 notify lead_1 Billing backlog · billing: 18 waiting · limit 15",
  ]);
});
