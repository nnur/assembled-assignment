// The add or edit form of `bun run rules`: one field at a time. Enter goes forward, up goes back, escape cancels.
import type { Rule } from "../rules-engine/rules.ts";

export const FIELDS = [
  { name: "name", question: "Rule name" },
  { name: "metric", question: "Metric (tickets_waiting, seconds_over_sla, seconds_out_of_adherence or seconds_on_call)" },
  { name: "subjects", question: "Queue or agent ids, separated by commas" },
  { name: "operator", question: "Operator (> >= < <=)" },
  { name: "threshold", question: "Threshold" },
  { name: "at_least", question: "How many of them must match" },
  { name: "clear_window_sec", question: "Seconds it must stay fine before the alert clears" },
  { name: "recipient_id", question: "Who to tell (recipient id)" },
  { name: "alert_per", question: "One alert for the whole rule, or one per queue or agent (rule or subject)" },
] as const;

export type FieldName = (typeof FIELDS)[number]["name"];
export type FormValues = Record<FieldName, string>;
export type FormState = { step: number; values: FormValues };
export type Key = { kind: "text"; text: string } | { kind: "backspace" } | { kind: "enter" } | { kind: "up" } | { kind: "escape" };
export type KeyResult = { kind: "editing"; state: FormState } | { kind: "submitted"; values: FormValues } | { kind: "cancelled" };

const NUMBER_FIELDS: FieldName[] = ["threshold", "at_least", "clear_window_sec"];

export function newRuleForm(): FormState {
  return {
    step: 0,
    values: { name: "", metric: "", subjects: "", operator: ">", threshold: "", at_least: "1", clear_window_sec: "300", recipient_id: "", alert_per: "rule" },
  };
}

/** A form filled in with the rule's current values, for editing. */
export function ruleForm(rule: Rule): FormState {
  return {
    step: 0,
    values: {
      name: rule.name,
      metric: rule.metric,
      subjects: rule.subjects.join(", "),
      operator: rule.operator,
      threshold: String(rule.threshold),
      at_least: String(rule.at_least),
      clear_window_sec: String(rule.clear_window_sec),
      recipient_id: rule.recipient_id,
      alert_per: rule.alert_per,
    },
  };
}

export function pressKey(state: FormState, key: Key): KeyResult {
  const field = FIELDS[state.step]!.name;
  const current = state.values[field];
  switch (key.kind) {
    case "text":
      return editing(state, { values: { ...state.values, [field]: current + key.text } });
    case "backspace":
      return editing(state, { values: { ...state.values, [field]: current.slice(0, -1) } });
    case "up":
      return editing(state, { step: Math.max(0, state.step - 1) });
    case "enter":
      if (state.step === FIELDS.length - 1) return { kind: "submitted", values: state.values };
      return editing(state, { step: state.step + 1 });
    case "escape":
      return { kind: "cancelled" };
  }
}

function editing(state: FormState, change: Partial<FormState>): KeyResult {
  return { kind: "editing", state: { ...state, ...change } };
}

/** The values as the rules API takes them. A number field that isn't a number is sent as typed, so the API says what is wrong. */
export function toRuleBody(values: FormValues): Record<FieldName, unknown> {
  const body: Record<string, unknown> = {};
  for (const { name } of FIELDS) body[name] = convert(name, values[name]);
  return body as Record<FieldName, unknown>;
}

/** Only the fields that differ, converted for the API. */
export function changedFields(before: FormValues, after: FormValues): Partial<Record<FieldName, unknown>> {
  const changes: Partial<Record<FieldName, unknown>> = {};
  for (const { name } of FIELDS) {
    if (before[name] !== after[name]) changes[name] = convert(name, after[name]);
  }
  return changes;
}

function convert(field: FieldName, text: string): unknown {
  if (field === "subjects") return text.split(",").map((subject) => subject.trim()).filter(Boolean);
  if (NUMBER_FIELDS.includes(field)) return text.trim() !== "" && !Number.isNaN(Number(text)) ? Number(text) : text;
  return text.trim();
}
