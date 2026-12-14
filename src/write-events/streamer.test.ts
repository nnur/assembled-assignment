import { expect, test } from "bun:test";
import type { RawEvent } from "../db/store.ts";
import { Streamer } from "./streamer.ts";

const PATH = "data/events.jsonl";

async function run(speed: number) {
  const sent: { e: RawEvent; afterMs: number }[] = [];
  const start = Date.now();
  const streamer = new Streamer({ path: PATH, speed });
  streamer.onEvent((e) => sent.push({ e, afterMs: Date.now() - start }));
  await streamer.start();
  return sent;
}

test("sends every event in file order", async () => {
  const sent = await run(1_000_000);
  expect(sent.length).toBe(96);
  expect(sent[0]!.e.event_id).toBe("evt_01HXYZ001");
  expect(sent[95]!.e.event_id).toBe("evt_01HXYZ096");
});

test("spaces events by their timestamps, divided by speed", async () => {
  const sent = await run(60_000); // 90 min of events plays in ~90ms
  expect(sent[93]!.e.ts).toBe("2026-05-26T10:30:00Z");
  expect(sent[93]!.afterMs).toBeGreaterThanOrEqual(85);
});

test("late events arrive after the event before them, so they stay late", async () => {
  const sent = await run(60_000);
  expect(sent[94]!.e.event_id).toBe("evt_01HXYZ050"); // ts 09:36:30, comes after a 10:30 event
  expect(sent[94]!.afterMs).toBeGreaterThanOrEqual(sent[93]!.afterMs);
  expect(sent[95]!.afterMs).toBeGreaterThanOrEqual(sent[93]!.afterMs);
});
