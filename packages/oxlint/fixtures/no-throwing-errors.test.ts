// A failed node:assert check fails the test it runs in.
import * as NodeAssert from "node:assert";
// oxlint-disable-next-line schnau/no-throwing-errors -- fixture: an invariant module in a test
import invariant from "tiny-invariant";

import { it } from "@effect/vitest";

it("asserts", () => {
  NodeAssert.equal(1 + 1, 2);
  invariant(true);
});
