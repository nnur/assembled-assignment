import { Database } from "bun:sqlite";

export const DATABASE_PATH = process.env.DATABASE_PATH ?? "data/app.db";

/** Opens the app database, with foreign keys enforced. If another process briefly holds a lock, it waits instead of failing. */
export function openDatabase(path = DATABASE_PATH, { readonly = false } = {}): Database {
  const db = readonly ? new Database(path, { readonly: true }) : new Database(path);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA foreign_keys = ON"); // SQLite leaves them off unless asked, per connection
  return db;
}
