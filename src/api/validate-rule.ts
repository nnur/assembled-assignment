import { z } from "zod";
import { METRICS, type MetricName } from "../rules-engine/metrics.ts";
import { compare, type NewRule } from "../rules-engine/rules.ts";

const metricNames = Object.keys(METRICS) as [MetricName, ...MetricName[]];
const operators = Object.keys(compare) as [NewRule["operator"], ...NewRule["operator"][]];

const ruleSchema = z
  .strictObject({
    name: z.string({ error: "name is required" }).trim().min(1, "name is required"),
    metric: z.enum(metricNames, { error: `metric must be one of: ${metricNames.join(", ")}` }),
    subjects: z.array(z.string().trim().min(1), { error: "subjects must be a non-empty list of queue or agent ids" })
      .min(1, "subjects must be a non-empty list of queue or agent ids")
      .refine((subjects) => new Set(subjects).size === subjects.length, "subjects must not list the same id twice"),
    operator: z.enum(operators, { error: `operator must be one of: ${operators.join(" ")}` }),
    threshold: z.number({ error: "threshold must be a number" }),
    at_least: z.int({ error: "at_least must be a whole number, 1 or more" }).min(1, "at_least must be a whole number, 1 or more"),
    clear_window_sec: z.int({ error: "clear_window_sec must be a whole number of seconds, 0 or more" })
      .min(0, "clear_window_sec must be a whole number of seconds, 0 or more"),
    recipient_id: z.string({ error: "recipient_id is required" }).trim().min(1, "recipient_id is required"),
    enabled: z.boolean({ error: "enabled must be true or false" }).default(true),
    alert_per: z.enum(["rule", "subject"], { error: 'alert_per must be "rule" or "subject"' }).default("rule"),
  }, { error: "the body must be a JSON object describing a rule" })
  .refine((rule) => rule.at_least <= rule.subjects.length, {
    error: "at_least can't be more than the number of subjects",
    path: ["at_least"],
  })
  .refine((rule) => rule.alert_per === "rule" || rule.at_least === 1, {
    // at_least is about the group; with one alert per subject, one subject recovering would clear the others' alerts too
    error: 'alert_per "subject" needs at_least 1, because each queue or agent alerts on its own',
    path: ["at_least"],
  });

/** Checks a rule sent to the API. Returns the rule, or every problem found. */
export function validateRule(body: unknown): { rule: NewRule } | { errors: string[] } {
  const result = ruleSchema.safeParse(body);
  if (!result.success) {
    return {
      errors: result.error.issues.flatMap((issue) =>
        issue.code === "unrecognized_keys" ? issue.keys.map((key) => `unknown field: "${key}"`) : [issue.message],
      ),
    };
  }
  return { rule: result.data };
}
