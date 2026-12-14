// `bun run rules`: add, edit, or turn rules on and off through the rules API. The demo or `bun run api` must be running.
import { render } from "ink";
import { RulesApi } from "./api.ts";
import { RulesApp } from "./app.tsx";

const url = process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 3000}`;
const api = new RulesApi(url);

if (!(await api.isRunning())) {
  console.log(`Could not reach the rules API at ${url}. Start it with \`bun run demo\` or \`bun run api\`.`);
  process.exit(1);
}
await render(<RulesApp api={api} />).waitUntilExit();
