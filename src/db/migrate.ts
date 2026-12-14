import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { openDatabase } from "./database.ts";

const SCHEMA = readFileSync(`${import.meta.dir}/schema.sql`, "utf8");

/** Creates any missing tables. Safe to run again. */
export function migrate(db: Database): void {
  db.run(SCHEMA);
}

if (import.meta.main) migrate(openDatabase());
