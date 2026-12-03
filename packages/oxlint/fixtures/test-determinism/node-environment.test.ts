// Node is where the test runs anyway, and nothing emulates the DOM.
// @vitest-environment node
import { expect, it } from "@effect/vitest";

it("adds", () => {
  expect(1 + 1).toBe(2);
});
