import { defineRule, type ESTree, type Scope, type Variable } from "@oxlint/plugins";

import { enclosingFunction, memberKey, pathOf, unwrap } from "./internal/syntax.ts";

// Ported from T3 Code's rule of the same name (github.com/pingdotgg/t3code, MIT, copyright T3 Tools
// Inc.). T3 reports any schema in a member expression. Here a schema that reads a value bound inside
// the function, such as a parameter's `table.codec`, passes, because it can't be hoisted.

const COMPILERS = new Set([
  "is",
  "asserts",
  "decodeEffect",
  "decodeExit",
  "decodeOption",
  "decodePromise",
  "decodeResult",
  "decodeSync",
  "decodeUnknownExit",
  "decodeUnknownEffect",
  "decodeUnknownOption",
  "decodeUnknownPromise",
  "decodeUnknownResult",
  "decodeUnknownSync",
  "encodeExit",
  "encodeEffect",
  "encodeOption",
  "encodePromise",
  "encodeResult",
  "encodeSync",
  "encodeUnknownExit",
  "encodeUnknownEffect",
  "encodeUnknownOption",
  "encodeUnknownPromise",
  "encodeUnknownResult",
  "encodeUnknownSync",
]);

const contains = (outer: ESTree.Span, inner: ESTree.Span) =>
  inner.start >= outer.start && inner.end <= outer.end;

/** The variables `node` reads, from its scope and the scopes nested in it. */
function variablesRead(scope: Scope, node: ESTree.Node): ReadonlyArray<Variable> {
  return [
    ...scope.references.flatMap((reference) =>
      reference.resolved !== null && contains(node, reference.identifier)
        ? [reference.resolved]
        : [],
    ),
    ...scope.childScopes
      .filter((child) => contains(node, child.block))
      .flatMap((child) => variablesRead(child, node)),
  ];
}

/** `decodeSync` for `Schema.decodeSync`, null for any other callee. */
function schemaMember(callee: ESTree.Node): string | null {
  const expression = unwrap(callee);

  if (expression.type !== "MemberExpression") return null;

  const object = unwrap(expression.object);

  return object.type === "Identifier" && object.name === "Schema" ? memberKey(expression) : null;
}

/** A decoder or encoder compiled and run inside a function is compiled again on every call. */
export const noInlineSchemaCompile = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Schema decoder and encoder compiler calls inside function bodies; hoist them to module scope.",
    },
    messages: {
      inlineSchema:
        "Hoist Schema.{{method}}(...) to module scope. Both the inline schema and the compiled function are rebuilt on every call, so move the compiled function to a module-level const.",
      inlineCompile:
        "Hoist Schema.{{method}}(...) to module scope. The compiled function is rebuilt on every call, so move it to a module-level const.",
    },
  },
  create(context) {
    /** `Homework` or `Sync.Row`: a schema declared once, somewhere else. */
    const isStaticSchemaReference = (node: ESTree.Node) => {
      const expression = unwrap(node);

      if (expression.type === "Identifier") return /^[A-Z]/u.test(expression.name);

      return expression.type === "MemberExpression" && pathOf(expression) !== null;
    };

    /** `Schema.Struct({ … })`: a schema built right here, on every call. */
    const isInlineSchema = (node: ESTree.Node): boolean => {
      const expression = unwrap(node);

      if (expression.type !== "CallExpression") return false;

      const member = schemaMember(expression.callee);

      if (member !== "fromJsonString") return member !== null;

      const [inner] = expression.arguments;

      return inner !== undefined && (isStaticSchemaReference(inner) || isInlineSchema(inner));
    };

    /**
     * Whether `node` reads a value bound inside the function, such as a parameter, a loop's entry or
     * a call's result, which a module-level const can't hold. A local const with a schema built from
     * module-level values doesn't count, because it can move out with the compiler.
     */
    const readsLocal = (node: ESTree.Node, seen: Set<Variable> = new Set()): boolean =>
      variablesRead(context.sourceCode.getScope(node), node).some((variable) => {
        const definition = variable.defs[0];

        if (
          variable.scope.type === "module" ||
          variable.scope.type === "global" ||
          definition === undefined ||
          contains(node, definition.name) ||
          seen.has(variable)
        ) {
          return false;
        }

        seen.add(variable);

        const init =
          definition.node.type === "VariableDeclarator" &&
          definition.parent?.type === "VariableDeclaration" &&
          definition.parent.kind === "const"
            ? definition.node.init
            : null;

        return (
          init === null ||
          !(isInlineSchema(init) || isStaticSchemaReference(init)) ||
          readsLocal(init, seen)
        );
      });

    return {
      CallExpression(node) {
        const method = schemaMember(node.callee);

        if (method === null || !COMPILERS.has(method) || enclosingFunction(node) === null) return;

        const call = node.parent;

        if (call.type !== "CallExpression" || unwrap(call.callee) !== node) return;

        const [schema] = node.arguments;

        if (schema === undefined || readsLocal(schema)) return;

        if (isInlineSchema(schema)) {
          context.report({ node: node.callee, messageId: "inlineSchema", data: { method } });
        } else if (isStaticSchemaReference(schema)) {
          context.report({ node: node.callee, messageId: "inlineCompile", data: { method } });
        }
      },
    };
  },
});
