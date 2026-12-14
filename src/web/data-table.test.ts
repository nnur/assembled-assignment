import { expect, test } from "bun:test";
import { isAtBottom } from "./data-table.tsx";

test("a table scrolled to the bottom, or within a few pixels of it, follows new rows", () => {
  expect(isAtBottom({ scrollTop: 700, clientHeight: 300, scrollHeight: 1000 })).toBe(true);
  expect(isAtBottom({ scrollTop: 698, clientHeight: 300, scrollHeight: 1000 })).toBe(true);
  expect(isAtBottom({ scrollTop: 0, clientHeight: 300, scrollHeight: 300 })).toBe(true); // nothing to scroll
});

test("a table the user scrolled up stays where it is", () => {
  expect(isAtBottom({ scrollTop: 600, clientHeight: 300, scrollHeight: 1000 })).toBe(false);
});
