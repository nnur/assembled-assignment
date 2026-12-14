// The calls `bun run rules` makes to the rules API.
import type { Rule } from "../rules-engine/rules.ts";

export type SaveResult = { ok: true; rule: Rule } | { ok: false; errors: string[] };

export class RulesApi {
  constructor(private url: string) {}

  async isRunning(): Promise<boolean> {
    return fetch(`${this.url}/metrics`).then((response) => response.ok, () => false);
  }

  async list(): Promise<Rule[]> {
    return (await fetch(`${this.url}/rules`)).json() as Promise<Rule[]>;
  }

  add(rule: Record<string, unknown>): Promise<SaveResult> {
    return this.save("POST", "/rules", rule);
  }

  /** Changes only the fields given. */
  edit(id: number, changes: Record<string, unknown>): Promise<SaveResult> {
    return this.save("PATCH", `/rules/${id}`, changes);
  }

  private async save(method: string, path: string, body: Record<string, unknown>): Promise<SaveResult> {
    const response = await fetch(`${this.url}${path}`, { method, body: JSON.stringify(body) });
    const result = (await response.json()) as Rule & { errors?: string[]; error?: string };
    if (response.ok) return { ok: true, rule: result };
    return { ok: false, errors: result.errors ?? [result.error ?? `the API answered ${response.status}`] };
  }
}
