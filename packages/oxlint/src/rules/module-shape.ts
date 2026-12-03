import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

import { stringsOption } from "./internal/options.ts";
import { fileStart, moduleExportName } from "./internal/syntax.ts";

// A module is one PascalCase `.ts` file, or a platform twin of it that Metro picks (`X.web.ts`).
// Components (`.tsx`) and tests (`X.test.ts`) don't match.
const MODULE_FILE = /^(?<name>[A-Z][A-Za-z0-9]*)(?:\.(?:web|native|ios|android))?\.ts$/u;

const MODULE_FILE_SUFFIXES = [".ts", ".web.ts", ".native.ts", ".ios.ts", ".android.ts"];

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/u;

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/** A relative path or a subpath import such as `#/ui/Button.tsx`. */
function isLocal(source: string): boolean {
  return source.startsWith("./") || source.startsWith("../") || source.startsWith("#");
}

/** TypeScript or JavaScript, named with its extension or without one, unlike `./shader.wgsl`. */
function isCode(source: string): boolean {
  const extension = NodePath.posix.extname(source);

  return extension === "" || CODE_EXTENSIONS.has(extension);
}

/** A path, or conditions and fallbacks for one. */
type ImportTarget =
  | string
  | null
  | ReadonlyArray<ImportTarget>
  | { readonly [condition: string]: ImportTarget };

interface ImportMap {
  /** The directory of the package.json, which the targets are relative to. */
  readonly root: string;
  /** Its `imports`, such as `{ "#/*": "./src/*" }`. */
  readonly imports: Readonly<Record<string, ImportTarget>>;
}

const importMaps = new Map<string, ImportMap | null>();

/** The `imports` of the package.json nearest to `directory`. */
function importMapFor(directory: string): ImportMap | null {
  const cached = importMaps.get(directory);

  if (cached !== undefined) return cached;

  const manifest = NodePath.join(directory, "package.json");
  const parent = NodePath.dirname(directory);
  let found: ImportMap | null = null;

  if (NodeFS.existsSync(manifest)) {
    const { imports = {} }: Partial<Pick<ImportMap, "imports">> = JSON.parse(
      NodeFS.readFileSync(manifest, "utf8"),
    );

    found = { root: directory, imports };
  } else if (parent !== directory) {
    found = importMapFor(parent);
  }

  importMaps.set(directory, found);

  return found;
}

/** The path that `#/core/Tree` maps to through an entry such as `"#/*": "./src/*"`. */
function resolveSubpathImport(source: string, importer: string): string | null {
  const map = importMapFor(NodePath.dirname(importer));

  if (map === null) return null;

  for (const [pattern, target] of Object.entries(map.imports)) {
    const [prefix = "", suffix, ...more] = pattern.split("*");

    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- package.json arrives as JSON, and conditional targets are objects this lookup skips.
    if (suffix === undefined || more.length > 0 || typeof target !== "string") continue;

    if (source.startsWith(prefix) && source.endsWith(suffix)) {
      const match = source.slice(prefix.length, source.length - suffix.length);

      return NodePath.join(map.root, target.replace("*", match));
    }
  }

  return null;
}

/** Whether `./Tree`, written without its extension, is `Tree.ts` or one of its platform twins. */
function isExtensionlessModule(source: string, importer: string): boolean {
  const path = source.startsWith("#")
    ? resolveSubpathImport(source, importer)
    : NodePath.resolve(NodePath.dirname(importer), source);

  return path !== null && MODULE_FILE_SUFFIXES.some((suffix) => NodeFS.existsSync(path + suffix));
}

/** The namespace a module file exports itself as, or null when the import names no module file. */
function moduleName(source: string, importer: string): string | null {
  if (!isLocal(source)) return null;

  const base = NodePath.posix.basename(source);
  const name = MODULE_FILE.exec(base)?.groups?.name;

  if (name !== undefined) return name;

  return PASCAL_CASE.test(base) && isExtensionlessModule(source, importer) ? base : null;
}

interface ExportedValue {
  readonly name: string;
  readonly kind: string;
}

/** The values a declaration exports: the names an `export * as` of the same name clashes with. */
function exportedValues(node: ESTree.Declaration): ReadonlyArray<ExportedValue> {
  if (node.type === "VariableDeclaration") {
    const kind = node.kind === "const" ? "constant" : "variable";

    return node.declarations.flatMap(({ id }) =>
      id.type === "Identifier" ? [{ name: id.name, kind }] : [],
    );
  }

  if (node.type === "TSEnumDeclaration") return [{ name: node.id.name, kind: "enum" }];

  if (node.type === "ClassDeclaration" && node.id !== null) {
    return [{ name: node.id.name, kind: "class" }];
  }

  if (
    (node.type === "FunctionDeclaration" || node.type === "TSDeclareFunction") &&
    node.id !== null
  ) {
    return [{ name: node.id.name, kind: "function" }];
  }

  return [];
}

/**
 * `X.ts` ends with `export * as X from "./X.ts"`, and callers write `import { X } from "./X.ts"`.
 * Our modules are never imported or re-exported as a namespace or member by member. Local paths to
 * code are our modules, and so are the workspace packages that `ownPackages` names by prefix
 * (`"@stu/"`).
 */
export const moduleForm = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Require the self-exporting module form and named imports of our own modules.",
    },
    messages: {
      missingSelfExport:
        '`{{file}}` is a module. Export it as a namespace from inside itself: `export * as {{name}} from "./{{file}}"`.',
      selfNameTaken:
        '`{{file}}` is a module, but it also exports a {{kind}} named `{{name}}`, which `export * as {{name}}` would clash with. Name the {{kind}} for its role inside the module, as in `Html.Fragment` or `Sync.Service`, and add `export * as {{name}} from "./{{file}}"`.',
      namespaceImport:
        'Import our own modules by name, as in `import { Homework } from "./Homework.ts"`. Namespace imports are for dependencies such as `effect/Effect`.',
      namespaceExport:
        'Re-export our own modules by name, as in `export { Homework } from "./Homework.ts"`. Only a module\'s own self-export uses `export * as`.',
      memberImport:
        "`{{name}}.ts` exports itself as `{{name}}`. Import `{ {{name}} }` and write `{{name}}.{{member}}`.",
    },
    schema: [
      {
        type: "object",
        properties: { ownPackages: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const ownPackages = stringsOption(context, "ownPackages");

    const isOwn = (source: string) =>
      isCode(source) &&
      (isLocal(source) || ownPackages.some((prefix) => source.startsWith(prefix)));

    const file = NodePath.basename(context.filename);
    const self = MODULE_FILE.exec(file)?.groups?.name;
    let selfExported = false;
    let clash: ExportedValue | undefined;

    const checkMember = (source: string, member: string, node: ESTree.Node) => {
      const name = moduleName(source, context.filename);

      if (name !== null && member !== name) {
        context.report({ node, messageId: "memberImport", data: { name, member } });
      }
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;

        if (!isOwn(source)) return;

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            context.report({ node: specifier, messageId: "namespaceImport" });
          } else if (specifier.type === "ImportDefaultSpecifier") {
            checkMember(source, "default", specifier);
          } else {
            checkMember(source, moduleExportName(specifier.imported), specifier);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null) {
          if (node.declaration !== null) {
            clash ??= exportedValues(node.declaration).find(({ name }) => name === self);
          }

          return;
        }

        for (const specifier of node.specifiers) {
          checkMember(node.source.value, moduleExportName(specifier.local), specifier);
        }
      },
      ExportAllDeclaration(node) {
        const source = node.source.value;

        if (!isOwn(source)) return;

        const isSelfExport =
          self !== undefined &&
          node.exported !== null &&
          moduleExportName(node.exported) === self &&
          source === `./${file}`;

        if (isSelfExport) {
          selfExported = true;
        } else {
          context.report({ node, messageId: "namespaceExport" });
        }
      },
      "Program:exit"(node) {
        if (self === undefined || selfExported) return;

        if (clash === undefined) {
          context.report({
            node: fileStart(node),
            messageId: "missingSelfExport",
            data: { name: self, file },
          });
        } else {
          context.report({
            node: fileStart(node),
            messageId: "selfNameTaken",
            data: { name: self, file, kind: clash.kind },
          });
        }
      },
    };
  },
});
