import { defineRule, type ESTree } from "@oxlint/plugins";

import { staticString } from "./internal/syntax.ts";

// Ported from T3 Code's rule of the same name (github.com/pingdotgg/t3code, MIT, copyright T3 Tools
// Inc.).

const DOM_EMULATOR = /^(?:jsdom|happy-dom)(?:\/|$)/u;

// `// @vitest-environment node` names the environment tests run in anyway, and emulates nothing.
const ENVIRONMENT_COMMENT = /@vitest-environment(?:\s+(?<environment>\S+))?/u;

/** A test runs where its code runs: Node for logic, a real browser for the DOM. */
export const noDomTestEnvironment = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Reject per-file Vitest environments other than Node, and DOM emulator imports.",
    },
    messages: {
      domEnvironment:
        "Set the test environment in the Vitest project config, not per file, and don't emulate the DOM. jsdom and happy-dom pass what a real browser fails, so DOM tests run in a browser as `*.browser.test.tsx`.",
    },
  },
  create(context) {
    const check = (source: ESTree.Node | null | undefined) => {
      if (source === null || source === undefined) return;

      if (DOM_EMULATOR.test(staticString(source) ?? "")) {
        context.report({ node: source, messageId: "domEnvironment" });
      }
    };

    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = ENVIRONMENT_COMMENT.exec(comment.value);

          if (match === null || match.groups?.environment === "node") continue;

          context.report({
            // The comment's text starts after its `//` or `/*`.
            loc: context.sourceCode.getLocFromIndex(comment.start + 2 + match.index),
            messageId: "domEnvironment",
          });
        }
      },
      ImportDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          check(node.arguments[0]);
        }
      },
    };
  },
});
