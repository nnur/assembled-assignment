import { expect, test } from "bun:test";
import { sentNotifications, type AlertCard } from "./notifications.ts";

const billingBacklog: AlertCard = {
  rule: "Billing backlog",
  subject: "",
  recipient: "lead_1",
  sent: true,
  status: "cleared",
  firedAt: "09:30",
  clearedAt: "10:04",
  message: "Billing backlog · billing: 18 waiting · limit 15",
};
const tier2Backlog: AlertCard = { ...billingBacklog, rule: "Tier 2 backlog", recipient: "lead_2", sent: false, status: "firing", firedAt: "09:45", clearedAt: null, message: null };
const agentOut: AlertCard = {
  ...billingBacklog,
  rule: "Billing agents out of adherence",
  subject: "a_19",
  status: "firing",
  firedAt: "09:46",
  clearedAt: null,
  message: "Billing agents out of adherence · a_19: out 11m · limit 10m",
};

test("each alert gives one row when its message went out and one when it cleared, oldest first", () => {
  expect(sentNotifications([billingBacklog, tier2Backlog, agentOut])).toEqual([
    { status: "fired", rule: "Billing backlog", subject: "", message: "Billing backlog · billing: 18 waiting · limit 15", recipient: "lead_1", sentAt: "09:30" },
    { status: "fired", rule: "Billing agents out of adherence", subject: "a_19", message: "Billing agents out of adherence · a_19: out 11m · limit 10m", recipient: "lead_1", sentAt: "09:46" },
    { status: "cleared", rule: "Billing backlog", subject: "", message: "Cleared: Billing backlog", recipient: "lead_1", sentAt: "10:04" },
  ]);
});

test("a per-agent alert's cleared message names the agent", () => {
  const cleared = sentNotifications([{ ...agentOut, status: "cleared", clearedAt: "10:20" }]).at(-1);
  expect(cleared?.message).toBe("Cleared: Billing agents out of adherence (a_19)");
});
