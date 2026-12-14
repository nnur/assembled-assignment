import { expect, test } from "bun:test";
import type { Rule } from "../rules-engine/rules.ts";
import { changedFields, FIELDS, newRuleForm, pressKey, ruleForm, toRuleBody, type FormState } from "./form.ts";

const billingBacklog: Rule = {
  id: 1,
  name: "Billing backlog",
  metric: "tickets_waiting",
  subjects: ["billing"],
  operator: ">",
  threshold: 15,
  at_least: 1,
  clear_window_sec: 300,
  recipient_id: "lead_1",
  enabled: true,
  alert_per: "rule",
};

function typeText(state: FormState, text: string): FormState {
  for (const character of text) {
    const result = pressKey(state, { kind: "text", text: character });
    if (result.kind !== "editing") throw new Error("typing should keep the form open");
    state = result.state;
  }
  return state;
}

function press(state: FormState, key: Parameters<typeof pressKey>[1]) {
  return pressKey(state, key);
}

test("a new rule form starts on the first field, with the defaults filled in", () => {
  const form = newRuleForm();
  expect(form.step).toBe(0);
  expect(form.values).toMatchObject({ name: "", operator: ">", at_least: "1", clear_window_sec: "300", alert_per: "rule" });
});

test("an edit form starts with the rule's current values", () => {
  expect(ruleForm(billingBacklog).values).toEqual({
    name: "Billing backlog",
    metric: "tickets_waiting",
    subjects: "billing",
    operator: ">",
    threshold: "15",
    at_least: "1",
    clear_window_sec: "300",
    recipient_id: "lead_1",
    alert_per: "rule",
  });
});

test("typing fills the current field, and backspace deletes the last character", () => {
  let form = typeText(newRuleForm(), "VIPx");
  const result = press(form, { kind: "backspace" });
  if (result.kind !== "editing") throw new Error("expected editing");
  form = result.state;
  expect(form.values.name).toBe("VIP");
});

test("enter moves to the next field, and up goes back a step", () => {
  const afterEnter = press(newRuleForm(), { kind: "enter" });
  expect(afterEnter).toMatchObject({ kind: "editing", state: { step: 1 } });
  if (afterEnter.kind !== "editing") throw new Error("expected editing");
  expect(press(afterEnter.state, { kind: "up" })).toMatchObject({ kind: "editing", state: { step: 0 } });
});

test("up on the first field stays there", () => {
  expect(press(newRuleForm(), { kind: "up" })).toMatchObject({ kind: "editing", state: { step: 0 } });
});

test("enter on the last field submits the values", () => {
  const lastStep = { ...ruleForm(billingBacklog), step: FIELDS.length - 1 };
  expect(press(lastStep, { kind: "enter" })).toEqual({ kind: "submitted", values: lastStep.values });
});

test("escape cancels the form", () => {
  expect(press(newRuleForm(), { kind: "escape" })).toEqual({ kind: "cancelled" });
});

test("the values become a rule for the API: numbers are numbers and subjects are a list", () => {
  const values = { ...ruleForm(billingBacklog).values, subjects: "billing, vip ,", threshold: "20" };
  expect(toRuleBody(values)).toEqual({
    name: "Billing backlog",
    metric: "tickets_waiting",
    subjects: ["billing", "vip"],
    operator: ">",
    threshold: 20,
    at_least: 1,
    clear_window_sec: 300,
    recipient_id: "lead_1",
    alert_per: "rule",
  });
});

test("a number field that isn't a number is sent as typed, so the API can say what is wrong", () => {
  expect(toRuleBody({ ...newRuleForm().values, threshold: "lots" }).threshold).toBe("lots");
  expect(toRuleBody({ ...newRuleForm().values, threshold: "" }).threshold).toBe("");
});

test("an edit sends only the fields that changed", () => {
  const before = ruleForm(billingBacklog).values;
  expect(changedFields(before, { ...before, threshold: "20", subjects: "billing, vip" })).toEqual({ threshold: 20, subjects: ["billing", "vip"] });
  expect(changedFields(before, before)).toEqual({});
});
