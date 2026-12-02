// A browser test without JSX renders no component, so the component-test rules leave it alone.
import { beforeEach, expect, it } from "vite-plus/test";

const store = new Map<string, string>();

beforeEach(() => store.clear());

it("starts empty", () => {
  expect(store.size).toBe(0);
});
