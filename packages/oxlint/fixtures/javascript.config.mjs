// The Effect part skips JavaScript by default, so an unnamed `Effect.fn` here passes.
import * as Effect from "effect/Effect";

export const remove = Effect.fn(function* () {
  yield* Effect.void;
});
