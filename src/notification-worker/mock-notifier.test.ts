import { afterEach, expect, spyOn, test } from "bun:test";
import { sendNotification } from "./mock-notifier.ts";

const consoleLog = spyOn(console, "log").mockImplementation(() => {});
afterEach(() => consoleLog.mockClear());

test("the mock service prints who the notification goes to, its idempotency key, and what it says", () => {
  sendNotification("lead_1", "Billing backlog: billing has 18", "1-fired");
  expect(consoleLog).toHaveBeenCalledWith("[notify lead_1 key=1-fired] Billing backlog: billing has 18");
});
