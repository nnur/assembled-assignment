import { Clock } from "../clock.ts";
import { DATABASE_PATH } from "../db/database.ts";
import { EventStore } from "../db/store.ts";
import { Streamer } from "./streamer.ts";

const store = new EventStore(DATABASE_PATH);
const streamer = new Streamer({ path: "data/events.jsonl", speed: Number(process.env.SIM_SPEED ?? 1) });

streamer.onEvent((event) => {
  store.insert(event, Clock.getCurrentDate().toISOString());
  console.log(event.ts.slice(11, 19), event.type, event.event_id);
});

await streamer.start();
