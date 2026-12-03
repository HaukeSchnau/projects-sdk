import * as NodePath from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

import { stringsOption } from "./internal/options.ts";

// Modules whose exports throw when a check fails.
const ASSERTION_MODULES = new Set([
  "assert",
  "assert/strict",
  "node:assert",
  "node:assert/strict",
  "invariant",
  "tiny-invariant",
]);

// A failed assertion fails the test it runs in, which is what a test wants.
const TEST_ASSERTION_MODULES = new Set([
  "assert",
  "assert/strict",
  "node:assert",
  "node:assert/strict",
]);

const DEFAULT_TESTS = ["**/*.{test,spec}.{ts,tsx,mts}"];

function isPromiseReject(node: ESTree.CallExpression): boolean {
  const { callee } = node;

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Promise" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "reject"
  );
}

/** Nothing throws: a failure is a value in the return type, or in Effect's error channel. */
export const noThrowingErrors = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow throw, Promise.reject, assertion modules and assertion signatures.",
    },
    messages: {
      thrown:
        "Thrown errors hide failure outside the return type. Return an explicit failure value instead. In Effect code, fail in the error channel, and let defects die with `Effect.die`.",
      rejectedPromise:
        "Promise.reject hides failure outside the return type. Return an explicit failure value instead, or fail in the error channel in Effect code.",
      assertionModule:
        "`{{module}}` throws when its check fails. Return an explicit failure value instead, or fail in the error channel in Effect code.",
      assertionSignature:
        "An `asserts` signature can only fail by throwing. Return the refined value or an explicit failure instead.",
    },
    schema: [
      {
        type: "object",
        properties: { tests: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const tests = stringsOption(context, "tests");
    const path = NodePath.relative(context.cwd, context.filename);

    const isTest = (tests.length > 0 ? tests : DEFAULT_TESTS).some((glob) =>
      NodePath.matchesGlob(path, glob),
    );

    return {
      ThrowStatement(node) {
        context.report({ node, messageId: "thrown" });
      },
      CallExpression(node) {
        if (isPromiseReject(node)) context.report({ node, messageId: "rejectedPromise" });
      },
      ImportDeclaration(node) {
        const module = node.source.value;

        if (!ASSERTION_MODULES.has(module) || (isTest && TEST_ASSERTION_MODULES.has(module)))
          return;

        context.report({ node: node.source, messageId: "assertionModule", data: { module } });
      },
      TSTypePredicate(node) {
        if (node.asserts) context.report({ node, messageId: "assertionSignature" });
      },
    };
  },
});
