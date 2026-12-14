import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { Clock } from "./clock.ts";

const SIM_ENV = { SIM_START_AT: "2026-05-26T09:00:00Z", PROCESS_START_TIME: "2026-12-13T10:00:00Z" };

function clearSimEnv() {
  delete process.env.SIM_START_AT;
  delete process.env.PROCESS_START_TIME;
  delete process.env.SIM_SPEED;
}

beforeEach(clearSimEnv);
afterEach(() => {
  clearSimEnv();
  setSystemTime(); // back to the real time
});

test("nobody can make a new clock (enforced by the type check)", () => {
  // @ts-expect-error the constructor is private
  const notAllowed = () => new Clock();
  expect(notAllowed).toBeFunction(); // never called; the line above is the real check
});

test("no SIM_START_AT: real time", () => {
  setSystemTime(new Date("2026-12-13T10:00:00Z"));
  expect(Clock.getCurrentDate()).toEqual(new Date("2026-12-13T10:00:00Z"));
});

test("SIM_START_AT: start time plus time since the process started", () => {
  Object.assign(process.env, SIM_ENV);
  setSystemTime(new Date("2026-12-13T10:00:30Z"));
  expect(Clock.getCurrentDate()).toEqual(new Date("2026-05-26T09:00:30Z"));
});

test("SIM_SPEED: 30 real seconds at 60x = 30 simulated minutes", () => {
  Object.assign(process.env, SIM_ENV, { SIM_SPEED: "60" });
  setSystemTime(new Date("2026-12-13T10:00:30Z"));
  expect(Clock.getCurrentDate()).toEqual(new Date("2026-05-26T09:30:00Z"));
});

test("no PROCESS_START_TIME: counts from when this process started", () => {
  process.env.SIM_START_AT = "2026-05-26T09:00:00Z";
  setSystemTime(new Date(performance.timeOrigin + 30_000));
  const expected = Date.parse("2026-05-26T09:00:30Z");
  expect(Math.abs(Clock.getCurrentDate().getTime() - expected)).toBeLessThan(2);
});

test("a bad date fails loudly instead of using a wrong time", () => {
  const message = "SIM_START_AT and PROCESS_START_TIME must be valid dates";
  Object.assign(process.env, SIM_ENV, { SIM_START_AT: "nine am" });
  expect(() => Clock.getCurrentDate()).toThrow(message);

  Object.assign(process.env, SIM_ENV, { PROCESS_START_TIME: "nine am" });
  expect(() => Clock.getCurrentDate()).toThrow(message);
});
