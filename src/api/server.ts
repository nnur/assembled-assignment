// Runs the rules API.
import { DATABASE_PATH, openDatabase } from "../db/database.ts";
import { startRulesApi } from "./routes.ts";

const PORT = Number(process.env.API_PORT ?? 3000);
const db = openDatabase(DATABASE_PATH);

// Under the demo, a restart request goes to the demo program, which started this one. The short wait lets the answer reach the page first.
const restartDemo = () => setTimeout(() => process.kill(process.ppid, "SIGUSR1"), 100);
startRulesApi(db, PORT, { onRestart: process.env.DEMO ? restartDemo : undefined });
console.log(`rules API on http://localhost:${PORT}`);
