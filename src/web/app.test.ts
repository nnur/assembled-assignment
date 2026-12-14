import { expect, test } from "bun:test";
import { checkForm, toRuleBody } from "./app.tsx";

const filled = {
  name: "Billing backlog",
  metric: "tickets_waiting",
  subjects: ["billing", "vip"],
  operator: ">",
  threshold: "15",
  at_least: "1",
  clear_window_sec: "300",
  recipient_id: "lead_1",
  alert_per: "rule",
};

test("the form lists every obvious mistake before sending", () => {
  expect(checkForm({ ...filled, name: " ", subjects: [], threshold: "lots", recipient_id: "" })).toEqual([
    "name is required",
    "pick at least one queue or agent",
    "threshold must be a number",
    "pick a lead to notify",
  ]);
  expect(checkForm(filled)).toEqual([]);
});

test("the form sends numbers as numbers and the ids as a list", () => {
  expect(toRuleBody(filled)).toEqual({
    ...filled,
    threshold: 15,
    at_least: 1,
    clear_window_sec: 300,
    enabled: true,
  });
});
