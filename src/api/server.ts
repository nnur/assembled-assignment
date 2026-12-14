// Runs the rules API.
import { DATABASE_PATH, openDatabase } from "../db/database.ts";
import { startRulesApi } from "./routes.ts";

const PORT = Number(process.env.API_PORT ?? 3000);
const db = openDatabase(DATABASE_PATH);

startRulesApi(db, PORT);
console.log(`rules API on http://localhost:${PORT}`);
