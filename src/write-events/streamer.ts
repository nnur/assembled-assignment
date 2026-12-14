import { readFileSync } from "node:fs";

import type { RawEvent } from "../db/store.ts";

type Handler = (event: RawEvent) => void;

/** Replays the events file in order, spaced by timestamp. */
export class Streamer {
  private handlers: Handler[] = [];

  constructor(
    private opts: {
      path: string;
      speed: number; // times faster than real time: 10 = 10x, 60 = 1 min plays in 1 s
    },
  ) {}

  onEvent(handler: Handler): void {
    this.handlers.push(handler);
  }

  /** Sends every event to the handlers. Resolves when all are sent. */
  async start(): Promise<void> {
    const startedAt = Date.now();
    for (const { record, delayMs } of schedule(loadEvents(this.opts.path), this.opts.speed)) {
      const wait = startedAt + delayMs - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      for (const handler of this.handlers) handler(record);
    }
  }
}

function loadEvents(path: string): RawEvent[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RawEvent);
}

/** Give each event a send delay: time since the first event, divided by speed. Never goes backwards. */
function schedule(events: RawEvent[], speed: number): { record: RawEvent; delayMs: number }[] {
  const first = events[0];
  if (!first) return [];
  const t0 = Date.parse(first.ts);

  let prevDelayMs = 0;
  return events.map((record) => {
    const delayMs = Math.max(prevDelayMs, (Date.parse(record.ts) - t0) / speed);
    prevDelayMs = delayMs;
    return { record, delayMs };
  });
}
