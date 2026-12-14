import type { Database } from "bun:sqlite";
import { METRICS } from "../rules-engine/metrics.ts";
import { RuleStore } from "../rules-engine/rules.ts";
import { validateRule } from "./validate-rule.ts";
import { Clock } from "../clock.ts";
import rulesPage from "../web/index.html";
import { alertCards, recentEvents } from "./feed.ts";

/**
 * Starts the rules API and serves the rules page. Rules saved here are picked up by the notification worker on its next tick.
 * onRestart is set only when the API runs under the demo, which can restart everything.
 */
export function startRulesApi(db: Database, port: number, options: { onRestart?: () => void } = {}) {
  const rules = new RuleStore(db);
  return Bun.serve({
    port,
    routes: {
      "/": rulesPage,
      "/metrics": {
        GET: () => Response.json(Object.entries(METRICS).map(([name, metric]) => ({ name, label: metric.label, subject: metric.subject }))),
      },
      "/rules": {
        GET: () => Response.json(rules.listAll()),
        POST: async (request) => createRule(rules, await readJson(request)),
      },
      // What the page shows under the rules: the newest events up to the (simulated) time now, and the newest alerts.
      "/events": {
        GET: () => {
          const now = Clock.getCurrentDate();
          return Response.json({ now: now.toISOString(), events: recentEvents(db, now, 15) });
        },
      },
      "/alerts": {
        GET: () => Response.json(alertCards(db, 10)),
      },
      "/demo/restart": {
        POST: () => {
          if (!options.onRestart) return notFound();
          options.onRestart();
          return new Response(null, { status: 202 });
        },
      },
      "/rules/firing": {
        GET: () => Response.json(db.query("SELECT DISTINCT rule_id FROM alerts WHERE resolved_at IS NULL ORDER BY rule_id").values().flat()),
      },
      "/rules/:id": {
        PATCH: async (request) => editRule(rules, Number(request.params.id), await readJson(request)),
        DELETE: (request) => (rules.delete(Number(request.params.id)) ? new Response(null, { status: 204 }) : notFound()),
      },
    },
    fetch: () => notFound(),
  });
}

function createRule(rules: RuleStore, body: unknown): Response {
  const result = validateRule(body);
  if ("errors" in result) return Response.json({ errors: result.errors }, { status: 400 });

  let id: number | null;
  try {
    id = rules.add(result.rule);
  } catch (error) {
    console.error("could not save rule:", error);
    return Response.json({ errors: ["could not save the rule, please try again"] }, { status: 500 });
  }
  if (id === null) return Response.json({ errors: [`a rule named "${result.rule.name}" already exists`] }, { status: 409 });
  return Response.json({ id, ...result.rule }, { status: 201 });
}

/** Changes only the fields sent. Sending only `enabled` turns the rule on or off; any other change also clears its open alerts. */
function editRule(rules: RuleStore, id: number, body: unknown): Response {
  const current = rules.get(id);
  if (!current) return notFound();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json({ errors: ["the body must be a JSON object with the fields to change"] }, { status: 400 });
  }
  if (Object.keys(body).length === 1 && "enabled" in body) return setEnabled(rules, id, body.enabled);

  const { id: _, ...currentFields } = current;
  const result = validateRule({ ...currentFields, ...body });
  if ("errors" in result) return Response.json({ errors: result.errors }, { status: 400 });

  let outcome: ReturnType<RuleStore["update"]>;
  try {
    outcome = rules.update(id, result.rule, Clock.getCurrentDate());
  } catch (error) {
    console.error("could not save rule:", error);
    return Response.json({ errors: ["could not save the rule, please try again"] }, { status: 500 });
  }
  if (outcome === "not found") return notFound();
  if (outcome === "name taken") return Response.json({ errors: [`a rule named "${result.rule.name}" already exists`] }, { status: 409 });
  return Response.json(rules.get(id));
}

function setEnabled(rules: RuleStore, id: number, enabled: unknown): Response {
  if (typeof enabled !== "boolean") return Response.json({ errors: ["enabled must be true or false"] }, { status: 400 });
  if (!rules.setEnabled(id, enabled, Clock.getCurrentDate())) return notFound();
  return Response.json(rules.get(id));
}

function notFound(): Response {
  return Response.json({ error: "not found" }, { status: 404 });
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
