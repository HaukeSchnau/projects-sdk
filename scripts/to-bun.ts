// Moves one repository from pnpm to Bun: `bun scripts/to-bun.ts <repo-dir>`. See scripts/README.md.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface Manifest {
  [field: string]: Json | undefined;
  name?: string;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  patchedDependencies?: Record<string, string>;
  imports?: Record<string, string | { [condition: string]: Json }>;
  workspaces?:
    | string[]
    | {
        packages?: string[];
        catalog?: Record<string, string>;
        catalogs?: Record<string, Record<string, string>>;
      };
  trustedDependencies?: string[];
  engines?: Record<string, string>;
}

/** The pnpm-workspace.yaml settings this script reads. The others go to the report. */
interface PnpmWorkspace {
  [setting: string]: Json | undefined;
  allowBuilds?: Record<string, boolean>;
  onlyBuiltDependencies?: string[];
  minimumReleaseAgeExclude?: string[];
}

const ownPackages = ["@schnau/tsconfig", "@schnau/oxlint"];

// The SDK whose fetchBunDeps gives one hash on every system. Older pins move to it.
const sdkTag = "v0.8.0";
const sdkVersion = [0, 8, 0];

const workspaceField = (m: Manifest) => (Array.isArray(m.workspaces) ? {} : (m.workspaces ?? {}));

const workspacePatterns = (m: Manifest) =>
  Array.isArray(m.workspaces) ? m.workspaces : m.workspaces?.packages;

// Settings that `bun pm migrate` copies or this script maps, and pnpm's own guard, which means
// nothing to Bun.
const handled = new Set([
  "packages",
  "catalog",
  "catalogs",
  "overrides",
  "patchedDependencies",
  "allowBuilds",
  "onlyBuiltDependencies",
  "minimumReleaseAgeExclude",
  "pmOnFail",
]);

const repoArg = process.argv[2];

if (repoArg === undefined) {
  console.error("usage: bun scripts/to-bun.ts <repo-dir>");
  process.exit(2);
}

const repo = resolve(repoArg);

const report = new Map<string, string[]>();

const leftover = (heading: string, line: string) => {
  report.set(heading, [...(report.get(heading) ?? []), line]);
};

const printReport = (partial = false) => {
  console.log(`\nLeftovers ${partial ? "so far " : ""}for ${repo}:`);

  if (report.size === 0) console.log("  none");

  for (const [heading, lines] of report) {
    console.log(`\n${heading}:`);

    for (const line of lines) console.log(`  ${line}`);
  }
};

const rel = (path: string) => relative(repo, path) || ".";
const read = (path: string) => readFileSync(path, "utf8");
const readManifest = (path: string): Manifest => JSON.parse(read(path));

const writeManifest = (path: string, manifest: Manifest) =>
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);

/** Runs `cmd` in `cwd`, then `after`, and exits with the report so far when `cmd` failed. */
const run = (cmd: string[], cwd: string, after = () => {}) => {
  console.log(`$ (cd ${rel(cwd)} && ${cmd.join(" ")})`);
  const result = Bun.spawnSync(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] });
  after();

  if (result.exitCode !== 0) {
    console.error(`${cmd.join(" ")} exited with ${result.exitCode}; the migration stopped here.`);
    printReport(true);
    process.exit(1);
  }
};

/** `git ls-files` with `args`. A failed read exits, because an empty list hides every file from the report. */
const gitFiles = (...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", repo, "ls-files", "-z", ...args]);

  if (result.exitCode !== 0) {
    console.error(
      `git ls-files exited with ${result.exitCode}: ${result.stderr.toString().trim()}`,
    );
    process.exit(1);
  }

  return result.stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "");
};

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Calls `visit` with each index outside strings and comments, and the bracket depth there. */
const scan = (text: string, from: number, visit: (index: number, depth: number) => boolean) => {
  let depth = 0;

  for (let i = from; i < text.length; i++) {
    const c = text[i];

    if (c === '"' || c === "'" || c === "`") {
      if (visit(i, depth)) return;

      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }

    if (c === "/" && text[i + 1] === "/") {
      i = text.indexOf("\n", i);

      if (i === -1) return;
      continue;
    }

    if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i) + 1;

      if (i === 0) return;
      continue;
    }

    if (c === "{" || c === "(" || c === "[") depth++;

    if (c === "}" || c === ")" || c === "]") depth--;

    if (visit(i, depth)) return;
  }
};

/** The index of the `}` that closes the `{` at `open`. */
const closingBrace = (text: string, open: number) => {
  let close: number | undefined;
  scan(text, open, (i, depth) => {
    if (depth === 0) close = i;

    return depth === 0;
  });

  return close;
};

/** Where the object literal between `open` and `close` names `key` itself, and where its value starts. */
const topLevelKey = (text: string, open: number, close: number, key: string) => {
  let found: { value: number } | undefined;
  // The last character outside strings and comments, so a comment between `,` and the key is skipped.
  let before = "";
  scan(text, open, (i, depth) => {
    if (i >= close) return true;
    const match = new RegExp(`^(["']?)${key}\\1\\s*:\\s*`).exec(text.slice(i, close));

    // A property starts right after `{` or `,`; anywhere else the name is an expression.
    if (depth === 1 && match !== null && (before === "{" || before === ",")) {
      found = { value: i + match[0].length };

      return true;
    }

    if (/\S/.test(text[i] ?? "")) before = text[i] ?? "";

    return false;
  });

  return found;
};

// Tracked and untracked files that git doesn't ignore, so node_modules never counts.
const files = gitFiles("--cached", "--others", "--exclude-standard").filter((file) =>
  existsSync(join(repo, file)),
);

// Test fixtures, examples and vendored checkouts are not the repository's own packages.
const notOwn = /(^|\/)(\.repos|fixtures|examples?)\//;

// Every directory with its own lockfile installs on its own, such as a deploy stack.
const lockRoots = [
  ...new Set([
    repo,
    ...files
      .filter((file) => /(^|\/)(pnpm-lock\.yaml|bun\.lock)$/.test(file) && !notOwn.test(file))
      .map((file) => dirname(join(repo, file))),
  ]),
];

const atHead = (file: string) =>
  Bun.spawnSync(["git", "-C", repo, "cat-file", "-e", `HEAD:${file}`]).exitCode === 0;

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

// A root that HEAD already installs with Bun, such as a test fixture, isn't this migration's.
const roots = lockRoots.filter((root) => {
  const onBun =
    atHead(posix.join(rel(root), "bun.lock")) && !atHead(posix.join(rel(root), "pnpm-lock.yaml"));

  if (onBun) {
    leftover("Install roots that HEAD already installs with Bun (left as they are)", rel(root));

    return false;
  }

  if (
    root !== repo ||
    existsSync(join(root, "pnpm-lock.yaml")) ||
    existsSync(join(root, "pnpm-workspace.yaml"))
  )
    return true;

  const path = join(root, "package.json");

  if (!existsSync(path)) return false;

  const manifest = readManifest(path);

  return (
    (workspacePatterns(manifest)?.length ?? 0) > 0 ||
    dependencyFields.some((field) => Object.keys(manifest[field] ?? {}).length > 0)
  );
});

const workspaceDirs = (root: string, manifest: Manifest) => {
  const patterns = workspacePatterns(manifest) ?? [];
  const include = patterns.filter((p) => !p.startsWith("!"));
  const exclude = patterns.filter((p) => p.startsWith("!")).map((p) => new Bun.Glob(p.slice(1)));

  const dirs = include.flatMap((pattern) => [
    ...new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root, onlyFiles: true }),
  ]);

  return [
    root,
    ...dirs
      .map((file) => dirname(file))
      .filter((dir) => !dir.includes("node_modules") && !exclude.some((g) => g.match(dir)))
      .map((dir) => join(root, dir)),
  ];
};

const packageDirs = new Set(
  files
    .filter((file) => /(^|\/)package\.json$/.test(file))
    .map((file) => dirname(join(repo, file))),
);

/** The directory of the package that owns `path`: the nearest one with a package.json. */
const packageDir = (path: string): string => {
  const dir = dirname(path);

  return packageDirs.has(dir) || dir === repo ? dir : packageDir(dir);
};

const has = (manifest: Manifest, dependency: string) =>
  manifest.dependencies?.[dependency] !== undefined ||
  manifest.devDependencies?.[dependency] !== undefined;

const isExpoApp = (manifest: Manifest) => has(manifest, "expo");

const isPublished = (manifest: Manifest) =>
  manifest.name !== undefined && manifest.private !== true;

const expoRuntimeVersions = (config: Json | undefined): Json[] => {
  if (!(config instanceof Object) || Array.isArray(config)) return [];
  const expo = config["expo"] instanceof Object ? config["expo"] : config;

  if (Array.isArray(expo)) return [];

  return [expo, expo["ios"], expo["android"]].flatMap((c) =>
    c instanceof Object && !Array.isArray(c) && c["runtimeVersion"] !== undefined
      ? [c["runtimeVersion"]]
      : [],
  );
};

const isFingerprint = (version: Json) =>
  version instanceof Object && !Array.isArray(version) && version["policy"] === "fingerprint";

/** The text between the `(` that ends before `start` and its matching `)`. */
const callArguments = (text: string, start: number) => {
  let depth = 1;
  let at = start;

  for (; at < text.length && depth > 0; at++) {
    if (text[at] === "(") depth++;
    else if (text[at] === ")") depth--;
  }

  return text.slice(start, at - 1);
};

/**
 * An Expo app's runtime-version policy, from app.json or app.config.json, which Expo hands a
 * dynamic app.config.* as `config`. A static config that isn't JSON (Expo reads JSON5), a dynamic
 * config that sets runtimeVersion itself or doesn't spread the `config` it gets, and a dynamic
 * config with no static config under it are "unknown".
 */
const runtimeVersionPolicy = (dir: string): "fingerprint" | "other" | "unknown" => {
  const staticPath = ["app.config.json", "app.json"]
    .map((name) => join(dir, name))
    .find((path) => existsSync(path));

  const dynamicPath = ["ts", "mts", "cts", "js", "mjs", "cjs"]
    .map((ext) => join(dir, `app.config.${ext}`))
    .find((path) => existsSync(path));

  let config: Json = null;

  try {
    if (staticPath !== undefined) config = JSON.parse(read(staticPath));
  } catch {
    return "unknown";
  }

  const fromStatic = expoRuntimeVersions(config).some(isFingerprint) ? "fingerprint" : "other";

  if (dynamicPath === undefined) return fromStatic;

  const dynamic = read(dynamicPath).replace(/\/\*[^]*?\*\/|(^|\s)\/\/.*/g, "$1");

  // A call whose arguments mention the config, such as `withRuntime({ ...config })` or
  // `withX(({ config }) => …)`, and a spread of anything but `config` or one of its fields can set
  // runtimeVersion out of sight.
  const callsWithConfig = [...dynamic.matchAll(/([\w$]+)\s*\(/g)].some(
    (m) =>
      !/^(default|function|return|await|if|for|while|switch|catch)$/.test(m[1] ?? "") &&
      /\bconfig\b/.test(callArguments(dynamic, m.index + m[0].length)),
  );

  if (callsWithConfig || /\.\.\.(?!\s*config(\??\.[\w$]+)*\s*[,}\s])/.test(dynamic)) {
    return "unknown";
  }

  if (/\bruntimeVersion\b/.test(dynamic)) {
    return /\bruntimeVersion\s*:\s*\{\s*policy\s*:\s*["']fingerprint["']/.test(dynamic)
      ? "fingerprint"
      : "unknown";
  }

  // `module.exports = require("./expo.config")` hides what it returns.
  if (staticPath === undefined || !/\.\.\.\s*[\w.]*\bconfig\b/.test(dynamic)) return "unknown";

  return fromStatic;
};

// Expo CLI and Electron run on Node, and a package on npm is tested on the Node its users run.
const needsNode = (manifest: Manifest) =>
  isExpoApp(manifest) || has(manifest, "electron") || isPublished(manifest);

const codeFile = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

// pnpm as a command or its files, not the word: a CV can list pnpm among its skills.
const pnpmCommand =
  /\bpnpm\s+(-{1,2}\w[\w-]*|install|i|add|remove|rm|run|exec|dlx|store|fetch|pack|publish|why|list|ls|update|up|outdated|audit|patch|patch-commit|prune|rebuild|deploy|test|start|config|approve-builds)\b|pnpm-(lock|workspace)\.yaml|node_modules\/\.pnpm|\bPnpm\./;

// Lines a specific report entry names, which "Other mentions of pnpm" leaves out.
const reported = new Set<string>();

/** The package's own source files, as paths relative to the repository. */
const ownCode = (dir: string) =>
  files.filter((file) => codeFile.test(file) && packageDir(join(repo, file)) === dir);

const platformNodeImport = /["']@effect\/platform-node(\/[^"']*)?["']/;

/**
 * pnpm's commands in a package.json script, in Bun's, and for a package that runs on Bun, node's
 * and tsx's too. A command with no sure Bun form stays as it is, for the report.
 */
const bunScript = (command: string, scripts: Record<string, string>, onBun: boolean) => {
  // Leave ambiguous shell syntax for the report. Separators can be part of a quoted argument.
  if (/["'`\\]/.test(command) && /&&|\|\||;/.test(command)) return command;

  return command
    .split(/(\s*(?:&&|\|\||;)\s*)/)
    .map((part) => {
      const [, env = "", program, rest = ""] = /^((?:\w+=\S*\s+)*)(\S+)\s*(.*)$/s.exec(part) ?? [];

      const [first = "", second = "", ...more] = rest.split(/\s+/);
      const tail = (words: string[]) => words.join(" ");

      if (onBun && (program === "node" || program === "tsx") && /^[^-\s]/.test(first)) {
        return first === "watch" ? part : `${env}bun ${rest}`;
      }

      if (program !== "pnpm") return part;

      // A selector that names a package or a directory; pnpm's `...`, `^`, `{}` and `!` have no Bun form.
      const filter = /^(?:--filter=|-F=?)(.+)$/.exec(first)?.[1];
      const selector = first === "--filter" || first === "-F" ? second : filter;
      const after = first === "--filter" || first === "-F" ? more : [second, ...more];

      if (selector !== undefined && /^[\w@./*-]+$/.test(selector) && !selector.includes("...")) {
        const [verb = "", ...args] = after;
        const [script, scriptArgs] = verb === "run" ? [args[0], args.slice(1)] : [verb, args];

        if (script === undefined || script === "exec" || script.startsWith("-")) return part;

        return `${env}bun run --filter ${selector} ${tail([script, ...scriptArgs])}`.trimEnd();
      }

      if (first === "run" && /^[\w:.-]+$/.test(second)) return `${env}bun ${rest}`;

      if (first === "exec" && second !== "") return `${env}${tail([second, ...more])}`;

      if (first === "install" && (second === "" || second === "--frozen-lockfile")) {
        return `${env}bun ${rest}`;
      }

      if (scripts[first] !== undefined) return `${env}bun run ${rest}`;

      return part;
    })
    .join("");
};

/** The name an override selector such as `vite@*`, `a>b@1` or `is-number@>=7` sets. */
const overrideTarget = (key: string) =>
  // A `>` right after `@`, a space or a comparator belongs to a version range.
  /^(@?[^@]+)/.exec(key.split(/(?<![@\s<>=|])>(?!=)/).at(-1) ?? key)?.[1] ?? key;

interface Exclude {
  name: string;
  comment: string[];
}

const bunfigMarker =
  "# A release installs once it is a day old. The excluded packages install the day they come out.";

/** bunfig.toml as vp lays it out: the array on one line up to 100 columns, unless a comment needs lines. */
const bunfigText = (excludes: Exclude[]) => {
  const oneLine = `minimumReleaseAgeExcludes = [${excludes.map((e) => `"${e.name}"`).join(", ")}]`;

  const array =
    oneLine.length <= 100 && excludes.every((e) => e.comment.length === 0)
      ? [oneLine]
      : [
          "minimumReleaseAgeExcludes = [",
          ...excludes.flatMap((e) => [
            ...e.comment.map((c) => (c === "" ? "  #" : `  # ${c}`)),
            `  "${e.name}",`,
          ]),
          "]",
        ];

  return ["[install]", bunfigMarker, "minimumReleaseAge = 86400", ...array, ""].join("\n");
};

/** Each comment block of pnpm-workspace.yaml, with the setting or entry it stands over or after. */
const workspaceComments = (text: string) => {
  const blocks: { key: string; lines: string[] }[] = [];
  let pending: string[] = [];
  let section = "";

  for (const line of text.split("\n")) {
    const comment = /^\s*#\s?(.*)$/.exec(line);

    if (comment !== null) {
      pending.push(comment[1] ?? "");
      continue;
    }

    const entry = /^(\s*)(?:-\s+)?["']?([^"':#]+?)["']?\s*(?::(?:\s|$)|$|#)/.exec(line);

    if (entry === null || line.trim() === "") continue;

    // A list item can sit at its key's indentation.
    const nested = entry[1] !== "" || /^\s*-\s/.test(line);

    if (!nested) section = entry[2] ?? "";
    const key = nested ? `${section} › ${entry[2]}` : section;
    const inline = /\s#\s?(.*)$/.exec(line.replace(/(["'])(?:(?!\1).)*\1/g, '""'))?.[1];
    const lines = inline === undefined ? pending : [...pending, inline];

    if (lines.length > 0) blocks.push({ key, lines });
    pending = [];
  }

  if (pending.length > 0) blocks.push({ key: "(end of file)", lines: pending });

  return blocks;
};

/** Every `name@version` in a bun.lock. */
const lockedPackages = (lockfile: string) =>
  new Set(
    [...read(lockfile).matchAll(/^ {4}"[^"]+": \["((?:@[^@"/]+\/)?[^@"]+)@([^"]+)"/gm)].map(
      (m) => `${m[1]}@${m[2]}`,
    ),
  );

// Bun takes only a bare name or an exact `name@version`.
const bunExclude = /^(@[^/@\s]+\/)?[^/@\s*]+(@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)?$/;
const bareName = /^(@[^/@\s]+\/)?[^/@\s:]+$/;

// The running Bun's minor; @types/bun releases track Bun's.
const typesBunRange = `^${Bun.version.split(".").slice(0, 2).join(".")}.0`;

/** Adds `"key": value` as the first entry of `compilerOptions`, keeping the file's comments. */
const addCompilerOption = (text: string, key: string, value: string, comment?: string) => {
  const entry = `${comment === undefined ? "" : `${comment}\n`}"${key}": ${value}`;
  const options = /"compilerOptions"\s*:\s*\{(\s*\})?/.exec(text);

  if (options === null) {
    const start = text.indexOf("{") + 1;

    return `${text.slice(0, start)}\n"compilerOptions": { ${entry} },${text.slice(start)}`;
  }

  const closing = options[1] ?? "";
  const at = options.index + options[0].length - closing.length;

  return `${text.slice(0, at)}\n${entry}${closing === "" ? "," : ""}${text.slice(at)}`;
};

const parsesAsJsonc = (text: string) => {
  try {
    Bun.JSONC.parse(text);

    return true;
  } catch {
    return false;
  }
};

/** pnpm-lock.yaml without the importers' `link:` dependencies on the root package. */
const withoutRootLinks = (lockText: string) => {
  const lines = lockText.split("\n");
  const kept: string[] = [];
  let importer: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (/^\S/.test(line)) importer = line === "importers:" ? "" : undefined;
    else if (importer !== undefined) importer = /^  '?([^'\s]+?)'?:$/.exec(line)?.[1] ?? importer;

    const target = /^      \S.*:$/.test(line)
      ? /^        version: link:(.+)$/.exec(lines[i + 2] ?? "")?.[1]
      : undefined;

    const nested = importer !== undefined && importer !== "" && importer !== ".";

    if (nested && target !== undefined && posix.join(importer ?? "", target) === ".") i += 2;
    else kept.push(line);
  }

  return kept.join("\n");
};

/**
 * Replaces `catalog:` ranges, in the dependencies and the overrides, with the catalog's own, and
 * drops the catalog once none is left.
 */
const inlineCatalog = (manifest: Manifest, path: string) => {
  const { catalog = {}, catalogs = {} } = workspaceField(manifest);
  let unresolved = false;

  const inline = (ranges: Record<string, string> = {}, nameOf = (key: string) => key) => {
    for (const [key, range] of Object.entries(ranges)) {
      const catalogName = /^catalog:(.*)$/.exec(range)?.[1];

      if (catalogName === undefined) continue;

      const name = nameOf(key);

      const value =
        catalogName === "" || catalogName === "default"
          ? (catalog[name] ?? catalogs["default"]?.[name])
          : catalogs[catalogName]?.[name];

      if (value === undefined) {
        leftover("catalog: ranges with no catalog entry", `${rel(path)}: ${key}: ${range}`);
        unresolved = true;
      } else {
        ranges[key] = value;
      }
    }
  };

  for (const field of dependencyFields) inline(manifest[field]);
  inline(manifest.overrides, overrideTarget);

  if (!unresolved) delete manifest.workspaces;
};

const catalogName = (range: string) => {
  const name = /^catalog:(.*)$/.exec(range)?.[1];

  return name === "default" ? "" : name;
};

/**
 * Gives an override that names the catalog the catalog's range when no dependency names that entry,
 * because knip counts no override as a use of it, then drops the entries no dependency names.
 */
const pruneCatalog = (rootManifest: Manifest, manifests: Manifest[], path: string) => {
  const field = workspaceField(rootManifest);
  const { default: defaultCatalog, ...named } = field.catalogs ?? {};

  const catalogs = new Map(Object.entries({ ...named, "": field.catalog ?? defaultCatalog }));

  const used = new Set(
    manifests.flatMap((m) =>
      dependencyFields.flatMap((f) =>
        Object.entries(m[f] ?? {}).flatMap(([name, range]) => {
          const catalog = catalogName(range);

          return catalog === undefined ? [] : [`${catalog}\0${name}`];
        }),
      ),
    ),
  );

  for (const [selector, range] of Object.entries(rootManifest.overrides ?? {})) {
    const catalog = catalogName(range);
    const name = overrideTarget(selector);
    const value = catalog === undefined ? undefined : catalogs.get(catalog)?.[name];

    if (value !== undefined && !used.has(`${catalog}\0${name}`)) {
      rootManifest.overrides = { ...rootManifest.overrides, [selector]: value };
      edited.add(rootManifest);
    }
  }

  for (const [catalog, entries = {}] of catalogs) {
    for (const name of Object.keys(entries).filter((n) => !used.has(`${catalog}\0${n}`))) {
      delete entries[name];
      edited.add(rootManifest);
      leftover(
        "Catalog entries no dependency names any more (dropped)",
        `${rel(path)}: ${catalog === "" ? "" : `${catalog}: `}${name}`,
      );
    }
  }

  if (field.catalog !== undefined && Object.keys(field.catalog).length === 0) delete field.catalog;

  for (const [name, entries] of Object.entries(field.catalogs ?? {})) {
    if (Object.keys(entries).length === 0) delete field.catalogs?.[name];
  }

  if (field.catalogs !== undefined && Object.keys(field.catalogs).length === 0) {
    delete field.catalogs;
  }
};

const edited = new Set<Manifest>();

// The package.json of every package a root migrated: the only ones the no-vp fallback rewrites.
const migratedManifests = new Set<string>();

const ciPath = join(repo, ".calder/ci.ts");
const ci = existsSync(ciPath) ? read(ciPath) : "";
const calderStacks = new Map<string, { bun: boolean; at: string }>();

// Calder's Alchemy tasks take a stack object, often shared by plan and deploy. Its config is
// relative to its dir. Only that stack inherits the runner.
const stackObjects = new Map<string, number>();

scan(ci, 0, (i) => {
  if (ci[i] === "{") {
    const name = /\bconst\s+(\w+)\s*=\s*$/.exec(ci.slice(0, i))?.[1];

    if (name !== undefined) stackObjects.set(name, i);
  }

  if (ci[i] !== "A" && ci[i] !== "s" && ci[i] !== "p") return false;

  if (/\w/.test(ci[i - 1] ?? "")) return false;

  // `stack: x`, `placement: { … }`, or the shorthand `{ stack, … }`.
  const call =
    /^(Alchemy\.(?:plan|deploy|destroy)\(\s*|(?:stack|placement):\s*)(\w+|\{)/.exec(ci.slice(i)) ??
    /^()(stack|placement)\s*[,}]/.exec(ci.slice(i));

  if (call === null) return false;
  const arg = call[2] ?? "";
  const open = arg === "{" ? i + call[0].length - 1 : stackObjects.get(arg);

  if (open === undefined) return false;
  const close = closingBrace(ci, open);

  if (close === undefined) return false;

  const field = (key: string) => {
    const entry = topLevelKey(ci, open, close, key);

    return entry === undefined ? undefined : /^["']([^"']+)["']/.exec(ci.slice(entry.value))?.[1];
  };

  const runner = field("runner");
  const stackFields = ["dir", "config", "env", "shell", "setup", "runner"];

  if (
    !call[0].startsWith("Alchemy.") &&
    !stackFields.some((key) => topLevelKey(ci, open, close, key) !== undefined)
  ) {
    return false;
  }

  // A stack runs on Bun only if every task that runs it says so.
  const path = posix.join(field("dir") ?? ".", field("config") ?? "alchemy.run.ts");
  calderStacks.set(path, {
    bun: (calderStacks.get(path)?.bun ?? true) && runner === "bun",
    at: calderStacks.get(path)?.at ?? `.calder/ci.ts:${lineOf(ci, open)}`,
  });

  return false;
});

const alchemyStacks: { path: string; config: string; platformBun: boolean }[] = [];
let repoNeedsNode = false;

const migrateRoot = async (root: string) => {
  const manifestPath = join(root, "package.json");
  const lockfile = join(root, "pnpm-lock.yaml");
  const workspaceFile = join(root, "pnpm-workspace.yaml");
  const workspaceText = existsSync(workspaceFile) ? read(workspaceFile) : "";

  const workspace: PnpmWorkspace =
    workspaceText === "" ? {} : ((await import(workspaceFile)).default ?? {});

  const fromPnpm = existsSync(lockfile);
  const comments = workspaceComments(workspaceText);

  if (fromPnpm) {
    // `bun pm migrate` can't link a workspace to the root package (oven-sh/bun#23026), so it
    // migrates the lockfile without those links and `bun install` adds them back. --force replaces
    // the bun.lock of a run whose install failed.
    const lockText = read(lockfile);
    writeFileSync(lockfile, withoutRootLinks(lockText));
    run(["bun", "pm", "migrate", "--force"], root, () => writeFileSync(lockfile, lockText));

    for (const [setting, value] of Object.entries(workspace)) {
      if (!handled.has(setting)) {
        leftover(
          "pnpm settings with no Bun equivalent",
          `${rel(workspaceFile)}: ${setting}: ${JSON.stringify(value)}`,
        );
      }
    }
  }

  const rootManifest = readManifest(manifestPath);

  // `bun pm migrate` writes a catalog for a single package too, and the conventions use `catalog:`
  // only in monorepos.
  if (
    rootManifest.workspaces !== undefined &&
    (workspacePatterns(rootManifest) ?? []).length === 0
  ) {
    inlineCatalog(rootManifest, manifestPath);
    edited.add(rootManifest);
  }

  const dirs = workspaceDirs(root, rootManifest);

  const bunfig = join(root, "bunfig.toml");
  const excludes: Exclude[] = ownPackages.map((name) => ({ name, comment: [] }));

  for (const name of workspace.minimumReleaseAgeExclude ?? []) {
    if (!bunExclude.test(name)) {
      leftover(
        "minimumReleaseAgeExclude entries Bun can't take (dropped)",
        `${rel(workspaceFile)}: ${name}`,
      );
    } else if (!excludes.some((e) => e.name === name)) {
      excludes.push({ name, comment: [] });
    }
  }

  for (const entry of excludes) {
    entry.comment = comments
      .filter((c) => c.key === `minimumReleaseAgeExclude › ${entry.name}`)
      .flatMap((c) => c.lines);
  }

  const generated = bunfigText(excludes);
  const ours = !existsSync(bunfig) || (fromPnpm && read(bunfig) === generated);

  if (ours) {
    writeFileSync(bunfig, generated);
  } else if (!read(bunfig).includes("minimumReleaseAge")) {
    leftover("bunfig.toml without minimumReleaseAge", rel(bunfig));
  }

  const allowed = [
    ...Object.entries(workspace.allowBuilds ?? {})
      .filter(([, allow]) => allow)
      .map(([rule]) => rule),
    ...(workspace.onlyBuiltDependencies ?? []),
  ];

  // trustedDependencies takes names, so a rule for one version or file stays a decision.
  for (const rule of allowed.filter((r) => !bareName.test(r))) {
    leftover(
      "allowBuilds rules for a version or file (trust the whole package by hand, or don't)",
      `${rel(workspaceFile)}: ${rule}`,
    );
  }

  if (rootManifest.trustedDependencies === undefined) {
    rootManifest.trustedDependencies = [
      ...new Set(allowed.filter((r) => bareName.test(r))),
    ].toSorted();
    edited.add(rootManifest);
  }

  const catalog = workspaceField(rootManifest).catalog;
  const members: { path: string; manifest: Manifest }[] = [];

  for (const dir of dirs) {
    const path = join(dir, "package.json");
    const manifest = dir === root ? rootManifest : readManifest(path);
    const own = !notOwn.test(`${rel(dir)}/`);
    const code = ownCode(dir);
    members.push({ path, manifest });
    migratedManifests.add(path);

    const configs = has(manifest, "alchemy")
      ? code.filter(
          (file) =>
            calderStacks.has(file) ||
            /(^|\/)alchemy\.run\.[cm]?[jt]s$/.test(file) ||
            /^\s*export default Alchemy\.Stack\(/m.test(read(join(repo, file))),
        )
      : [];

    for (const config of configs) {
      alchemyStacks.push({ path, config, platformBun: has(manifest, "@effect/platform-bun") });
    }

    const nodeTask = configs.some((file) => calderStacks.get(file)?.bun === false);

    // Code on @effect/platform-node runs on Node until it moves to @effect/platform-bun by hand, so
    // its types stay Node's.
    const onPlatformNode = code.some((file) => platformNodeImport.test(read(join(repo, file))));

    if (own && (needsNode(manifest) || nodeTask || onPlatformNode)) repoNeedsNode = true;
    const onBun = !needsNode(manifest) && !onPlatformNode && !nodeTask;

    // @expo/fingerprint ignores `**/node_modules/**/node_modules/**`, every path in pnpm's
    // node_modules/.pnpm, so it hashed no native module until Bun's flat layout.
    const policy = fromPnpm && isExpoApp(manifest) ? runtimeVersionPolicy(dir) : "other";

    if (policy === "fingerprint") {
      leftover(
        "Expo apps whose fingerprint runtime version changes (the fingerprint now hashes their native modules: ship new store builds; installed apps get no OTA update until they install one)",
        rel(path),
      );
    } else if (policy === "unknown") {
      leftover(
        'Expo apps to check the runtime-version policy of (with policy "fingerprint" the runtime version changes, because the fingerprint now hashes their native modules)',
        rel(path),
      );
    }

    if (manifest["packageManager"] !== undefined) {
      delete manifest["packageManager"];
      edited.add(manifest);
    }

    for (const [script, before] of Object.entries(manifest.scripts ?? {})) {
      const command = bunScript(before, manifest.scripts ?? {}, onBun);

      if (command !== before) {
        manifest.scripts = { ...manifest.scripts, [script]: command };
        edited.add(manifest);
      }

      if (/\bpnpm\b/.test(command)) {
        leftover("Scripts that call pnpm", `${rel(path)}: ${script}: ${command}`);
      }

      for (const tool of ["node", "tsx"]) {
        if (new RegExp(`(^|[\\s;&|(])${tool}\\s`).test(command)) {
          leftover(
            `Scripts that run ${tool}${onBun ? "" : " in a package that stays on Node"}`,
            `${rel(path)}: ${script}: ${command}`,
          );
        }
      }

      if (
        script === "prepare" &&
        /\beffect-tsgo patch\b/.test(command) &&
        !command.includes("--no-typescript") &&
        !has(manifest, "typescript") &&
        !has(rootManifest, "typescript")
      ) {
        leftover(
          "prepare scripts to give --no-typescript (no typescript dependency to patch, so bun install fails)",
          `${rel(path)}: ${script}: ${command}`,
        );
      }
    }

    // bun pm pack ignores publishConfig's manifest fields, and doesn't add the root's LICENSE as
    // pnpm pack did.
    if (own && isPublished(manifest)) {
      const ignored = Object.keys(
        manifest["publishConfig"] instanceof Object ? manifest["publishConfig"] : {},
      ).filter((key) => !["access", "registry", "tag", "provenance"].includes(key));

      if (ignored.length > 0) {
        leftover(
          "publishConfig fields bun pm pack ignores (move them into the manifest, as @schnau/oxlint's exports in projects-sdk#16)",
          `${rel(path)}: ${ignored.join(", ")}`,
        );
      }

      const license = ["LICENSE", "LICENSE.md", "LICENSE.txt"].find((name) =>
        existsSync(join(repo, name)),
      );

      if (
        dir !== repo &&
        license !== undefined &&
        !readdirSync(dir).some((file) => /^LICEN[CS]E(\.\w+)?$/i.test(file))
      ) {
        writeFileSync(join(dir, license), read(join(repo, license)), { flag: "wx" });
        leftover(
          "LICENSE copied from the root into a published package (bun pm pack doesn't add it)",
          rel(join(dir, license)),
        );
      }
    }

    const tsconfigPath = join(dir, "tsconfig.json");
    const hasTsconfig = existsSync(tsconfigPath);
    const tsconfigBefore = hasTsconfig ? read(tsconfigPath) : "";
    let tsconfig = tsconfigBefore;
    const typesList = /"types"\s*:\s*\[(?<list>[^\]]*)\]/.exec(tsconfig)?.groups?.["list"];

    const types =
      typesList === undefined
        ? undefined
        : [...typesList.matchAll(/"(?<name>[^"]+)"/g)].map((m) => m.groups?.["name"]);

    const hashImporter = code.find((file) =>
      // A specifier, not any string: JSON schema's `$ref: "#/$defs/…"` is no import.
      /\b(from|import|require)(\s|\/\*([^*]|\*(?!\/))*\*\/)*\(?(\s|\/\*([^*]|\*(?!\/))*\*\/)*["']#\//.test(
        read(join(repo, file)),
      ),
    );

    if (hashImporter !== undefined) {
      const target = manifest.imports?.["#/*"];

      if (target === undefined || target instanceof Object) {
        leftover(
          '`#/` imports without a `"#/*"` path in package.json imports',
          `${hashImporter} (${rel(path)} imports: ${JSON.stringify(manifest.imports ?? {})})`,
        );
      } else if (!hasTsconfig) {
        leftover("`#/` imports without a tsconfig.json to mirror them", rel(dir));
      } else if (!/"paths"\s*:/.test(tsconfig)) {
        tsconfig = addCompilerOption(
          tsconfig,
          "paths",
          `{ "#/*": [${JSON.stringify(target)}] }`,
          `// Mirrors package.json "imports" for Bun, which rejects "#/" imports (1.4.5).`,
        );
      } else if (!/"#\/\*"\s*:/.test(tsconfig)) {
        leftover("tsconfig paths to extend with `#/*` by hand", rel(tsconfigPath));
      }
    }

    // Node's engine stays only where Node users get the code: a published package.
    if (!isPublished(manifest) && manifest.engines?.["node"] !== undefined) {
      delete manifest.engines["node"];

      if (Object.keys(manifest.engines).length === 0) delete manifest.engines;
      edited.add(manifest);
    }

    if (own && !needsNode(manifest) && onPlatformNode) {
      leftover(
        "Packages that keep Node's types and scripts (their code imports @effect/platform-node, so Node runs it until it moves to @effect/platform-bun)",
        rel(path),
      );
    }

    if (hasTsconfig && onBun) {
      if (types === undefined) {
        tsconfig = addCompilerOption(tsconfig, "types", `["bun"]`);
      } else if (types.length === 0) {
        leftover("tsconfig types: [] left without bun (no runtime globals)", rel(tsconfigPath));
      } else if (types.includes("node")) {
        tsconfig = tsconfig.replace(/"types"\s*:\s*\[[^\]]*\]/, (list) =>
          types.includes("bun")
            ? list.replace(/"node"\s*,\s*|,?\s*"node"/, "")
            : list.replace(/"node"/, '"bun"'),
        );
      } else if (!types.includes("bun")) {
        tsconfig = tsconfig.replace(
          /("types"\s*:\s*\[)([^\]]*?)(\s*\])/,
          (_, open: string, inner: string, close: string) =>
            `${open}${inner.replace(/,\s*$/, "")}, "bun"${close}`,
        );
      }

      const usesBunTypes = types === undefined || types.length > 0;

      if (usesBunTypes && manifest.devDependencies?.["@types/bun"] === undefined) {
        manifest.devDependencies = {
          ...manifest.devDependencies,
          "@types/bun": catalog === undefined ? typesBunRange : "catalog:",
        };
        edited.add(manifest);
      }

      // Also after a failed run, whose catalog entry `bun pm migrate --force` overwrote.
      if (
        manifest.devDependencies?.["@types/bun"] === "catalog:" &&
        catalog !== undefined &&
        catalog["@types/bun"] === undefined
      ) {
        catalog["@types/bun"] = typesBunRange;
        edited.add(rootManifest);
      }
    }

    // @types/node goes once none of the package's tsconfigs names it, such as a tools/ one with no
    // package.json of its own.
    const namesNode = (text: string) => /"types"\s*:\s*\[[^\]]*"node"/.test(text);

    const keepsNodeTypes =
      !hasTsconfig ||
      namesNode(tsconfig) ||
      files.some(
        (file) =>
          /(^|\/)tsconfig[^/]*\.json$/.test(file) &&
          file !== rel(tsconfigPath) &&
          !notOwn.test(file) &&
          packageDir(join(repo, file)) === dir &&
          namesNode(read(join(repo, file))),
      );

    if (onBun && !keepsNodeTypes && manifest.devDependencies?.["@types/node"] !== undefined) {
      delete manifest.devDependencies["@types/node"];
      edited.add(manifest);
    }

    if (tsconfig !== tsconfigBefore) {
      if (parsesAsJsonc(tsconfig)) {
        writeFileSync(tsconfigPath, tsconfig);
      } else {
        leftover("tsconfig.json edits that didn't parse (file left as it was)", rel(tsconfigPath));
      }
    }
  }

  // Bun runs a script's file itself, so tsx goes once no script or import uses it.
  const usesTsx =
    members.some(({ manifest }) =>
      Object.values(manifest.scripts ?? {}).some((c) =>
        /(^|[=\s;&|("'`])tsx(?=$|[\s;&|)"'`/])/.test(c),
      ),
    ) ||
    dirs.some((dir) =>
      ownCode(dir).some((file) => /["']tsx(\/[^"']*)?["']/.test(read(join(repo, file)))),
    );

  for (const { manifest } of members) {
    for (const field of dependencyFields) {
      const ranges = manifest[field];

      if (!usesTsx && ranges?.["tsx"] !== undefined) {
        delete ranges["tsx"];
        edited.add(manifest);
      }
    }
  }

  pruneCatalog(
    rootManifest,
    members.map((m) => m.manifest),
    manifestPath,
  );

  for (const { path, manifest } of members) if (edited.has(manifest)) writeManifest(path, manifest);

  // pnpm's node_modules/.pnpm survives `bun install`, and vitest went on resolving stale packages
  // from it.
  if (existsSync(join(root, "node_modules/.pnpm"))) {
    for (const dir of dirs) rmSync(join(dir, "node_modules"), { recursive: true, force: true });
  }

  // `bun pm migrate` leaves bun.lock behind the overrides it copies, and the edits above add
  // @types/bun. Without this install a frozen one fails with "overrides in package.json changed
  // since bun.lock was saved". It only resolves: the root's own `prepare` would start tools, such
  // as a dev shell, from inside the migration.
  run(["bun", "install", "--ignore-scripts"], root);

  leftover(
    "Installs that skipped lifecycle scripts (after reviewing the changes, run `bun install --force --frozen-lockfile` here to run trusted hooks and prepare)",
    rel(root),
  );
  const bunLock = join(root, "bun.lock");
  let written = ours ? excludes : [];

  if (ours && existsSync(bunLock)) {
    const locked = lockedPackages(bunLock);

    const kept = excludes.filter(
      (e) =>
        ownPackages.includes(e.name) ||
        (e.name.slice(1).includes("@")
          ? locked.has(e.name)
          : [...locked].some((p) => p.startsWith(`${e.name}@`))),
    );

    for (const e of excludes.filter((x) => !kept.includes(x))) {
      leftover(
        "minimumReleaseAgeExclude entries bun.lock doesn't name (dropped)",
        `${rel(workspaceFile)}: ${e.name}`,
      );
    }

    written = kept;
    writeFileSync(bunfig, bunfigText(kept));
  }

  for (const { key, lines } of comments) {
    if (written.some((e) => key === `minimumReleaseAgeExclude › ${e.name}`)) continue;
    leftover(
      "pnpm-workspace.yaml comments package.json can't carry, by the setting they explain (keep the reasons that still hold in a doc beside it, as Studienbuch's docs/internals/dependencies.md, linked from AGENTS.md)",
      `${rel(workspaceFile)}: ${key}: ${lines.join(" ")}`,
    );
  }

  // Bun runs only trustedDependencies' install scripts, so a script that ran before may be blocked now.
  const untrusted = existsSync(bunLock)
    ? Bun.spawnSync(["bun", "pm", "untrusted"], { cwd: root })
    : undefined;

  if (untrusted !== undefined && untrusted.exitCode !== 0) {
    leftover("bun pm untrusted failed (check blocked install scripts by hand)", rel(root));
  }

  for (const m of (untrusted?.stdout.toString() ?? "").matchAll(
    /^\.\/(?:\S*\/)?node_modules\/(\S+) @(\S+)\n((?: ».*\n?)*)/gm,
  )) {
    leftover(
      "Install scripts Bun blocks (trustedDependencies lacks them; `bun pm trust <name>` the ones the package needs)",
      `${rel(root)}: ${m[1]}@${m[2]} ${(m[3] ?? "").replaceAll(/\s*» /g, " ").trim()}`,
    );
  }

  // Node loads libstdc++ for a native addon; nixpkgs' Bun doesn't (sharp's, Dawn's).
  const addons = existsSync(join(root, "node_modules"))
    ? new Bun.Glob("**/*.node").scanSync({ cwd: join(root, "node_modules"), dot: true })
    : [];

  for (const file of addons) {
    const bytes = readFileSync(join(root, "node_modules", file));

    if (bytes.subarray(0, 4).toString("latin1") === "\x7fELF" && bytes.includes("libstdc++.so")) {
      leftover(
        "Native addons that link libstdc++, which nixpkgs' Bun doesn't load (a Nix package runs `patchelf --add-rpath ${lib.getLib stdenv.cc.cc}/lib` on these .node files only, since autoPatchelf on sharp's libvips-cpp.so makes it crash; a dev shell sets LD_LIBRARY_PATH to stdenv.cc.cc.lib; anna#14)",
        rel(join(root, "node_modules", file)),
      );
    }
  }

  // Only now, so a failed install leaves a run that can be repeated with the same report.
  rmSync(lockfile, { force: true });
  rmSync(workspaceFile, { force: true });
};

console.log(`Migrating ${roots.map(rel).join(", ")}`);

for (const root of roots) await migrateRoot(root);

// The SDK's toolchain, called as `import "${sdk}/lib/toolchain.nix" { ... }`,
// `import (inputs.projectSdk + "/lib/toolchain.nix") { ... }` or the flake's
// `projects-sdk.lib.toolchain { ... }`, with arguments in one brace pair.
const sdkCall = String.raw`(?:import\s+(?:"\$\{[^}"]+\}\/lib\/toolchain\.nix"|\(\s*[\w.-]+\s*\+\s*"\/lib\/toolchain\.nix"\s*\))|[\w.-]+\.lib\.toolchain)\s*\{[^{}]*\}`;

// ebb's and schnipsel's toolchain from before the SDK gave Bun projects bun.
const nodeOnlyToolchain = new RegExp(
  String.raw`^([ \t]*)\{\s*inherit\s*\(\s*(${sdkCall})\s*\)\s*nodejs\s*;\s*inherit\s*\(pkgs\)\s*bun\s*;\s*\}`,
  "gm",
);

// A `// { inherit (pkgs) bun; }` after the call, for the bun that the SDK now provides.
const callThenBun = new RegExp(
  String.raw`(${sdkCall})(\s*\/\/\s*\{)([^{}]*?)\n?[ \t]*inherit\s*\(pkgs\)\s*bun\s*;([^{}]*)\}`,
  "g",
);

// The comment over that toolchain, which the rewrite makes wrong.
// Each gap and the tail stay inside `#` lines, so a comment with no period leaves the Nix after it.
const nodeOnlyComment = new RegExp(
  `${"Bun installs the dependencies, so only Node comes from the SDK;".replaceAll(
    " ",
    String.raw`(?:[\t #]|\n[\t ]*#)+`,
  )}${String.raw`(?:[^.\n]|\n[\t ]*#)*\.`}`,
);

const sdkCallMarker = /\/lib\/toolchain\.nix"|\blib\.toolchain\s*\{/g;

/** Adds `realNode = true;` after the call's last argument, in the style of the arguments. */
const withRealNode = (call: string) => {
  const open = call.lastIndexOf("{");
  const args = call.slice(open + 1, -1);
  const last = args.lastIndexOf(";");

  if (/\brealNode\b/.test(args) || last === -1) return call;

  const lastLine = args.slice(0, last).split("\n").at(-1) ?? "";

  const entry = args.includes("\n")
    ? `\n${/^\s*/.exec(lastLine)?.[0]}realNode = true;`
    : " realNode = true;";

  return `${call.slice(0, open + 1)}${args.slice(0, last + 1)}${entry}${args.slice(last + 1)}}`;
};

/** The calls this script edits: not those inside `inherit (...)`, a shape it doesn't know. */
const editableCalls = (text: string) =>
  [...text.matchAll(new RegExp(sdkCall, "g"))].filter(
    (m) => !/inherit\s*\(\s*$/.test(text.slice(0, m.index)),
  );

for (const file of files.filter((f) => f.endsWith(".nix") && !notOwn.test(f))) {
  const path = join(repo, file);
  const text = read(path);

  if (!new RegExp(sdkCallMarker.source).test(text)) continue;

  const nodeOnly = text.replace(
    nodeOnlyToolchain,
    (whole: string, indent: string, call: string) => {
      const open = call.lastIndexOf("{");
      const args = call.slice(open + 1, -1);

      if (args.includes("#")) return whole;

      const statements = args
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s !== "");

      const lines = statements.map((s) => `${indent}  ${s};`).join("\n");

      return `${indent}${call.slice(0, open).trimEnd()} {\n${lines}\n${indent}}`;
    },
  );

  let rewritten = (
    nodeOnly === text
      ? text
      : nodeOnly.replace(nodeOnlyComment, "bun.lock makes its toolchain Bun and Node.")
  ).replace(callThenBun, (_, call: string, open: string, before: string, after: string) =>
    `${before}${after}`.trim() === "" ? call : `${call}${open}${before}${after}}`,
  );

  if (repoNeedsNode) {
    for (const m of editableCalls(rewritten).toReversed()) {
      rewritten =
        rewritten.slice(0, m.index) + withRealNode(m[0]) + rewritten.slice(m.index + m[0].length);
    }
  }

  const calls = editableCalls(rewritten);

  for (const marker of rewritten.matchAll(sdkCallMarker)) {
    if (!calls.some((m) => marker.index >= m.index && marker.index < m.index + m[0].length)) {
      leftover(
        `Toolchain calls this script can't rewrite (the repository needs realNode = ${repoNeedsNode})`,
        `${file}:${lineOf(rewritten, marker.index)}`,
      );
    }
  }

  if (rewritten !== text) writeFileSync(path, rewritten);
}

const olderThanSdk = (version: number[]) => {
  const differs = version.findIndex((n, i) => n !== sdkVersion[i]);

  return differs !== -1 && (version[differs] ?? 0) < (sdkVersion[differs] ?? 0);
};

/** The parts of a flake.lock or devenv.lock this script reads. */
interface Lock {
  root: string;
  nodes: Record<
    string,
    {
      inputs?: Record<string, string | string[]>;
      locked?: Record<string, Json>;
      original?: Record<string, string>;
    }
  >;
}

/** The node names of the lock's root inputs, without those that follow another input. */
const rootInputs = (lock: Lock) =>
  new Map(
    Object.entries(lock.nodes[lock.root]?.inputs ?? {}).flatMap(([input, node]) =>
      Array.isArray(node) ? [] : [[input, node] as const],
    ),
  );

// Only a unique direct SDK input can be paired with a version in the adjacent declaration.
const sdkInput = (lock: Lock) => {
  const inputs = [...rootInputs(lock)].filter(
    ([, node]) => lock.nodes[node]?.original?.["repo"] === "projects-sdk",
  );

  return inputs.length === 1 ? inputs[0] : undefined;
};

const updateLock = (lockPath: string, ref: string) => {
  if (!existsSync(lockPath)) return;
  const text = read(lockPath);
  const lock: Lock = JSON.parse(text);
  const [input, name] = sdkInput(lock) ?? [];
  const original = name === undefined ? undefined : lock.nodes[name]?.original;

  const byHand = (why: string) =>
    leftover(
      `Lockfiles to move to the projects-sdk pin by hand (${why})`,
      `${rel(lockPath)} -> ${ref}`,
    );

  if (input === undefined || name === undefined || original?.["type"] !== "github") {
    return byHand("no unique GitHub input");
  }

  if (original["ref"] === ref) return;

  if (lockPath.endsWith("flake.lock")) {
    const update = Bun.spawnSync(["nix", "flake", "update", input], {
      cwd: dirname(lockPath),
    });

    if (update.exitCode !== 0)
      return byHand(`nix flake update: ${update.stderr.toString().trim()}`);
    const updated: Lock = JSON.parse(read(lockPath));

    if (updated.nodes[name]?.original?.["ref"] !== ref)
      return byHand("nix flake update left a different ref");

    return;
  }

  const url = `github:${original["owner"]}/${original["repo"]}/${ref}`;
  const prefetch = Bun.spawnSync(["nix", "flake", "prefetch", "--json", url]);

  if (prefetch.exitCode !== 0) {
    return byHand(`nix flake prefetch: ${prefetch.stderr.toString().trim()}`);
  }

  const { hash, locked } = JSON.parse(prefetch.stdout.toString());
  const { lastModified, owner, repo: sdkRepo, rev, type } = locked;

  lock.nodes[name] = {
    ...lock.nodes[name],
    locked: { lastModified, narHash: hash, owner, repo: sdkRepo, rev, type },
    original: { ...original, ref },
  };
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}${text.endsWith("\n") ? "\n" : ""}`);
};

// The pins that decide whether the SDK's toolchain knows bun.lock. A version pin older than
// sdkTag moves to it, with the lockfile beside it.
for (const file of files.filter(
  (f) => /(^|\/)(flake\.nix|devenv\.yaml)$/.test(f) && !notOwn.test(f),
)) {
  const path = join(repo, file);
  const text = read(path);
  const lines = text.split("\n");
  const refs: string[] = [];

  lines.forEach((line, i) => {
    if (!/projects-sdk/.test(line) || !/url/.test(line)) return;

    // `github:owner/projects-sdk/<ref>` or `…/projects-sdk(.git)?ref=<ref>`.
    const ref =
      /projects-sdk(?:\.git)?(?:\/|\?(?:[^"'\s]*&)?ref=)(?:refs\/tags\/)?([^"'\s&?]+)/.exec(
        line,
      )?.[1];

    const version = /^v?(\d+)\.(\d+)\.(\d+)$/
      .exec(ref ?? "")
      ?.slice(1)
      .map(Number);

    if (ref === undefined || version === undefined) {
      leftover(
        `projects-sdk pins to check (no version to compare; Bun projects need ${sdkTag} or later)`,
        `${file}:${i + 1}: ${line.trim()}`,
      );
    } else {
      const target = olderThanSdk(version) ? sdkTag : ref;
      refs.push(target);

      if (target === ref) return;
      lines[i] = line.replace(ref, target);
      leftover(
        `projects-sdk URLs moved to ${sdkTag} (its fetchBunDeps gives every system one hash)`,
        `${file}:${i + 1}: ${ref} -> ${target}`,
      );
    }
  });

  if (lines.join("\n") !== text) writeFileSync(path, lines.join("\n"));

  // A failed refresh leaves the new URL and an old lock. The lock itself tells us to retry.
  const lockPath = join(dirname(path), file.endsWith("flake.nix") ? "flake.lock" : "devenv.lock");

  if (refs.length === 1 && refs[0] !== undefined) updateLock(lockPath, refs[0]);
  else if (refs.length > 1) leftover("Multiple projects-sdk pins (update the lock by hand)", file);
}

if (existsSync(ciPath)) {
  const text = ci;
  const stdImport = /import \{([^}]*)\} from "@calder-ci\/std"(;?)/;
  const imported = stdImport.exec(text);
  let rewritten = text;

  if (/\bPnpm\.install\(/.test(text) && imported === null) {
    leftover(
      'Pnpm.install calls left: no `import { ... } from "@calder-ci/std"` to bind Bun in',
      rel(ciPath),
    );
  } else if (imported !== null) {
    rewritten = text.replaceAll("Pnpm.install(", "Bun.install(");
    const usesPnpm = /\bPnpm\./.test(rewritten);

    const names = (imported[1] ?? "")
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n !== "" && (n !== "Pnpm" || usesPnpm));

    if (rewritten !== text) {
      if (!names.includes("Bun")) names.push("Bun");
      rewritten = rewritten.replace(
        stdImport,
        `import { ${names.toSorted().join(", ")} } from "@calder-ci/std"${imported[2]}`,
      );
    }
  }

  // The store builds install themselves, with pnpm unless they're told (calder#249). Later calls
  // first, so the earlier ones' offsets stay valid.
  const storeBuild = /Expo\.(testflight|playInternal)\(\s*/g;
  const byHand = 'Expo store builds to give packageManager: "bun" by hand (needs calder#249)';
  const outcomes: string[] = [];

  for (const m of [...rewritten.matchAll(storeBuild)].toReversed()) {
    const open = m.index + m[0].length;
    const close = rewritten[open] === "{" ? closingBrace(rewritten, open) : undefined;

    if (close === undefined) {
      outcomes.push(byHand);
      continue;
    }

    const key = topLevelKey(rewritten, open, close, "packageManager");

    if (key === undefined) {
      const space = /^\s*/.exec(rewritten.slice(open + 1))?.[0] ?? "";

      const insert = space.includes("\n")
        ? `${space}packageManager: "bun",`
        : ` packageManager: "bun",${space === "" ? " " : ""}`;

      rewritten = rewritten.slice(0, open + 1) + insert + rewritten.slice(open + 1);
      outcomes.push('Expo store builds given packageManager: "bun" (needs calder#249)');
    } else if (/^["']bun["']/.test(rewritten.slice(key.value))) {
      outcomes.push('Expo store builds given packageManager: "bun" (needs calder#249)');
    } else if (/^["']pnpm["']/.test(rewritten.slice(key.value))) {
      rewritten = `${rewritten.slice(0, key.value)}"bun"${rewritten.slice(key.value + 6)}`;
      outcomes.push('Expo store builds switched from packageManager: "pnpm" to "bun"');
    } else {
      outcomes.push(byHand);
    }
  }

  // Report each call where it stands after the edits.
  const finalCalls = [...rewritten.matchAll(storeBuild)];

  outcomes.toReversed().forEach((heading, n) => {
    const m = finalCalls[n];

    if (m !== undefined)
      leftover(heading, `${rel(ciPath)}:${lineOf(rewritten, m.index)}: Expo.${m[1]}`);
  });

  // Calder inputs such as Files.of("pnpm-lock.yaml") name Bun's files.
  const pnpmFile = /(["'`])((?:[\w.-]+\/)*)pnpm-(lock|workspace)\.yaml\1/g;

  rewritten = rewritten.replace(
    pnpmFile,
    (match: string, quote: string, dir: string, kind: string, offset: number) => {
      const target = kind === "lock" ? "bun.lock" : "bunfig.toml";
      const root = resolve(repo, dir);

      if (!roots.includes(root) || !existsSync(join(root, target))) return match;

      leftover(
        "Calder inputs moved from pnpm's files to Bun's (bun.lock, and bunfig.toml for pnpm-workspace.yaml's settings)",
        `${rel(ciPath)}:${lineOf(rewritten, offset)}: ${match}`,
      );

      return `${quote}${dir}${target}${quote}`;
    },
  );

  if (rewritten !== text) {
    writeFileSync(ciPath, rewritten);
  }

  rewritten.split("\n").forEach((line, i) => {
    const at = `${rel(ciPath)}:${i + 1}`;

    if (/\bPnpm\./.test(line)) leftover("Pnpm references left in .calder/ci.ts", at);

    if (/\bpnpm\s+store\b/.test(line)) {
      leftover(
        "Calder shell lines that ask pnpm for its store (Bun's cache is BUN_INSTALL_CACHE_DIR, and an install takes no --store-dir)",
        at,
      );
    } else if (/\bpnpm\s+(-\S+\s+)*(install|i)\b/.test(line)) {
      leftover(
        'Calder shell lines that install with pnpm (`bun install --frozen-lockfile`; a commit from before the move, such as quick-checks\' base on main, has no bun.lock: install it with the pnpm its packageManager names, `bun x "$(node -p \'require("./package.json").packageManager\')" install`, as Studienbuch#454)',
        at,
      );
    } else if (pnpmCommand.test(line)) {
      leftover("Calder shell lines that run pnpm (`bun run <script>`, `bun x <bin>`)", at);
    } else {
      return;
    }

    reported.add(at);
  });
}

// oxfmt rejects the package.json that `bun pm migrate` writes, and the edits above don't format.
// Every changed file it formats, so a run after a failed one formats that one's edits too. A fixture
// or a package.json outside the migrated packages isn't the script's, and can be invalid on purpose.
const changed = gitFiles("--modified", "--others", "--exclude-standard").filter(
  (file) =>
    /(^|\/)(package\.json|tsconfig\.json|bunfig\.toml)$|^\.calder\/ci\.ts$/.test(file) &&
    existsSync(join(repo, file)),
);

const notOurs = (file: string) =>
  notOwn.test(file) || (file.endsWith("package.json") && !migratedManifests.has(join(repo, file)));

for (const file of changed.filter(notOurs)) {
  leftover("Changed files the script didn't write (not formatted)", file);
}

const unformatted = changed.filter((file) => !notOurs(file));

if (unformatted.length > 0) {
  const vp = join(repo, "node_modules/.bin/vp");

  if (existsSync(vp)) {
    run([vp, "fmt", ...unformatted], repo);
  } else {
    // package.json takes JSON.stringify's layout in oxfmt and prettier. tsconfig.json can carry
    // comments, which JSON.stringify drops.
    for (const file of unformatted) {
      const path = join(repo, file);

      if (file.endsWith("package.json")) writeManifest(path, readManifest(path));
      else leftover("Files left as the script wrote them (no vp to format them)", file);
    }
  }
}

// Every text file git doesn't ignore, after the edits above, for what only a person can move.
const mentions = new Map<string, number[]>();

/** The install root that holds `path`: the deepest directory with its own lockfile. */
const rootOf = (path: string) =>
  lockRoots
    .filter((r) => path.startsWith(`${r}/`))
    .reduce((a, b) => (b.length > a.length ? b : a), repo);

/** The `effect@<version>` in the bun.lock of the root that holds `path`. */
const lockedEffect = (path: string) => {
  const lockfile = join(rootOf(path), "bun.lock");

  if (!existsSync(lockfile)) return "no bun.lock";

  return /^\s*"effect": \["(effect@[^"]+)"/m.exec(read(lockfile))?.[1] ?? "no effect in bun.lock";
};

const hasPatches = files.some((file) => /(^|\/)patches\/[^/]+\.patch$/.test(file));

/** The `{ … }` around `index` in a Nix file, as offsets of its braces. */
const enclosingBraces = (text: string, index: number) => {
  let depth = 0;
  let open = -1;

  for (let i = index; i >= 0 && open === -1; i--) {
    if (text[i] === "}") depth++;
    else if (text[i] === "{" && depth-- === 0) open = i;
  }

  if (open === -1) return undefined;
  depth = 0;

  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return { open, close: i };
  }

  return undefined;
};

/**
 * Each devenv task in a Nix file that installs dependencies: the install's line, the task's lines,
 * and what it lacks to install over a checkout that pnpm installed.
 */
const installTasks = (text: string) =>
  [...text.matchAll(/\b(pnpm|bun)\s+install\b/g)].flatMap((m) => {
    // A comment, such as the guard's "a pnpm install's node_modules", is no install.
    if (text.slice(text.lastIndexOf("\n", m.index) + 1, m.index).includes("#")) return [];

    const braces = enclosingBraces(text, m.index);
    const task = braces === undefined ? "" : text.slice(braces.open, braces.close + 1);
    const watched = /\bexecIfModified\s*=\s*\[([^\]]*)\]/.exec(task)?.[1];

    if (braces === undefined || watched === undefined) return [];

    const entries = [...watched.matchAll(/"([^"]*)"/g)].map((e) => e[1] ?? "");
    const lacks: string[] = [];

    if (m[1] === "pnpm") lacks.push("`bun install --frozen-lockfile` in place of pnpm install");

    if (!/node_modules\/\.pnpm/.test(task) || !/\brm -rf node_modules\b/.test(task)) {
      lacks.push(
        "`if [ -d node_modules/.pnpm ]; then rm -rf node_modules; fi` before the install (an existing checkout keeps pnpm's node_modules)",
      );
    }

    const watch = (entry: string, present: boolean) => {
      if (!present) lacks.push(`${entry} in execIfModified`);
    };

    watch('"bun.lock"', entries.includes("bun.lock"));
    watch('"bunfig.toml"', entries.includes("bunfig.toml"));

    if (hasPatches)
      watch(
        "the patch files",
        entries.some((e) => e.includes("patch")),
      );

    for (const entry of entries.filter((e) => /pnpm-(lock|workspace)\.yaml$/.test(e))) {
      lacks.push(`no "${entry}" in execIfModified`);
    }

    if (entries.some((e) => e.endsWith(".modules.yaml"))) {
      lacks.push(
        "a bin Bun links, such as node_modules/.bin/<bin>, in execIfModified in place of pnpm's node_modules/.modules.yaml",
      );
    }

    return [
      {
        line: lineOf(text, m.index),
        lines: [lineOf(text, braces.open), lineOf(text, braces.close)] as const,
        lacks,
      },
    ];
  });

/** Whether `index` in a Nix file sits in a devenv process: `processes.<name> = { … }` or `processes = { <name> = { … }; }`. */
const inProcess = (text: string, index: number) => {
  for (let at = index, level = 0; level < 3; level++) {
    const braces = enclosingBraces(text, at);

    if (braces === undefined) return false;

    if (/\bprocesses(\.[\w"'-]+)?\s*=\s*$/.test(text.slice(0, braces.open))) return true;
    at = braces.open - 1;
  }

  return false;
};

// A script or doc can name the CLI runtime when Calder doesn't. `bunx alchemy` uses Node's shebang.
const alchemyOnBun = new Map<string, string[]>();
const releases = new Map<string, string | undefined>();

// Follow the local src binding and the fileset root in fetchPnpmDeps. An argument supplied
// by another file or a computed root needs the release build itself.
const releaseRoot = (path: string, text: string, open: number) => {
  const close = closingBrace(text, open);

  if (close === undefined) return undefined;
  const body = text.slice(open, close);

  const source =
    /\bsrc\s*=\s*([\w-]+)\s*;/.exec(body)?.[1] ??
    (/\binherit\b[^;]*\bsrc\s*;/.test(body) ? "src" : undefined);

  const binding = source === undefined ? body : text;
  const key = source ?? "src";
  const values = [...binding.matchAll(new RegExp(`\\b${key}\\s*=\\s*([^;]+);`, "g"))];
  const value = values[0]?.[1]?.trim();

  if (values.length !== 1 || value === undefined) return undefined;
  const literal = /^(?:\.\.?\/)[\w./-]+$/;

  if (literal.test(value)) return resolve(dirname(path), value);

  if (!/\.(?:toSource|projectSource)\s*\{/.test(value)) return undefined;
  const roots = /\binherit\s+root$/.test(value) ? text : value;
  const matches = [...roots.matchAll(/\broot\s*=\s*([./\w-]+)\s*(?:;|$)/g)];
  const root = matches[0]?.[1];

  return matches.length === 1 && root !== undefined && literal.test(root)
    ? resolve(dirname(path), root)
    : undefined;
};

for (const file of gitFiles("--cached", "--others", "--exclude-standard")) {
  const path = join(repo, file);
  const own = !notOwn.test(file);

  if (own && /(^|\/)package-lock\.json$/.test(file) && existsSync(path)) {
    leftover("npm lockfiles (Bun installs from bun.lock; delete them)", file);
  }

  if (!existsSync(path) || /(^|\/)(bun\.lock|pnpm-lock\.yaml|package-lock\.json)$/.test(file)) {
    continue;
  }

  const bytes = readFileSync(path);

  if (bytes.length > 1_000_000 || bytes.includes(0)) continue;
  const text = bytes.toString("utf8");
  const tasks = file.endsWith(".nix") ? installTasks(text) : [];
  // A file that calls the SDK's toolchain overrides its Node on purpose, as typeflake's npm does.
  const handMadeShell = file.endsWith(".nix") && !new RegExp(sdkCallMarker.source).test(text);
  // `with pkgs;` brings a bare `nodejs` into scope.
  const withPkgs = handMadeShell && /\bwith\s+pkgs\s*;/.test(text);

  let offset = 0;

  text.split("\n").forEach((line, i) => {
    const at = `${file}:${i + 1}`;
    const start = offset;
    offset += line.length + 1;

    // A task's install, pnpm files and guard go to the task's entry, and its comments need no
    // work; another pnpm command in it, such as `pnpm run generate`, is still a mention.
    const taskPnpm = /\bpnpm\s+install\b|pnpm-(lock|workspace)\.yaml|node_modules\/\.pnpm/g;
    const inTaskLines = tasks.some((t) => i + 1 >= t.lines[0] && i + 1 <= t.lines[1]);
    const comment = /^\s*#/.test(line);
    const inTask = inTaskLines && (comment || new RegExp(taskPnpm.source).test(line));

    // In code only a command or a file counts: a CV can list pnpm among its skills.
    const pnpmWord = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|jsonc?)$/.test(file)
      ? pnpmCommand
      : /\bpnpm/i;

    const mentionsPnpm =
      !reported.has(at) &&
      (inTaskLines ? !comment && pnpmWord.test(line.replace(taskPnpm, "")) : pnpmWord.test(line));

    const mention = () => mentions.set(file, [...(mentions.get(file) ?? []), i + 1]);

    if (
      /\bbun\s+(run\s+)?alchemy\b|\bbunx?\s+(-\S+\s+)*--bun\s+(-\S+\s+|run\s+)*alchemy\b/.test(
        line,
      ) &&
      file !== ".calder/ci.ts"
    ) {
      const root = rootOf(path);
      alchemyOnBun.set(root, [...(alchemyOnBun.get(root) ?? []), at]);
    }

    if (own && codeFile.test(file) && /\bprocess\.execPath\b/.test(line)) {
      leftover(
        "process.execPath uses (under Bun it is Bun: a tool handed it, such as yt-dlp's --js-runtimes, runs on Bun; hand such a tool the toolchain's real Node, as ralfs-jukebox#10's JUKEBOX_NODE)",
        `${at}: ${line.trim()}`,
      );
    }

    if (
      own &&
      codeFile.test(file) &&
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
      !/^\s*(\/\/|\/?\*)/.test(line) &&
      /\bBun\.serve\(|\b(Bun|Node)HttpServer\.(layer|make)\b|\bcreateServer\(/.test(line)
    ) {
      leftover(
        "Servers to check for Bun's idle timeout (Bun.serve ends a connection idle for 10 s, a running request included: a raw Bun.serve, or @effect/platform-bun before 4.1, needs idleTimeout, at most 255, as Studienbuch#455; platform-bun 4.1 and later sets 0)",
        `${at}: ${line.trim()}`,
      );
    }

    if (own && i === 0 && /^#!.*\bnode\b/.test(line)) {
      leftover("Shebangs that run node", `${at}: ${line.trim()}`);
    } else if (
      own &&
      /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(file) &&
      /["']@effect\/platform-node(\/[^"']*)?["']/.test(line)
    ) {
      leftover(
        "@effect/platform-node imports (add @effect/platform-bun at the effect version bun.lock has; the newest platform-bun can want a newer effect)",
        `${at}: ${line.trim()} (${lockedEffect(path)})`,
      );
    } else if (file.endsWith(".nix") && /\b(fetchPnpmDeps|pnpmConfigHook)\b/.test(line)) {
      const call = /\bfetchPnpmDeps\s*\{/.exec(line);

      if (!comment && call !== null) {
        const root = releaseRoot(path, text, start + call.index + call[0].length - 1);
        releases.set(at, root);
      }

      leftover(
        'fetchPnpmDeps and pnpmConfigHook call sites (use fetchBunDeps with os = "*"; cpu = "*" for one hash on every system, and bunConfigHook: projects-sdk docs/toolchain.md, "A Bun project\'s release")',
        `${at}: ${line.trim()}`,
      );
    } else if (file.endsWith(".nix") && !inTask && /pnpm-(lock|workspace)\.yaml/.test(line)) {
      leftover(
        "Nix files that name pnpm files (bun.lock replaces pnpm-lock.yaml; pnpm-workspace.yaml's catalog is in package.json's workspaces.catalog now, its install settings in bunfig.toml)",
        `${at}: ${line.trim()}`,
      );
    } else if (
      file.endsWith(".nix") &&
      /make(Binary)?Wrapper/.test(line) &&
      /\bnode(js[\w-]*)?\b/.test(line)
    ) {
      leftover(
        "makeWrapper lines that use node (wrap `bun --config=/dev/null --no-env-file <entry>`, or Bun loads the caller's bunfig.toml and .env)",
        `${at}: ${line.trim()}`,
      );
    } else if (
      file.endsWith(".nix") &&
      /\b(buildNpmPackage|fetchNpmDeps|npmConfigHook)\b/.test(line)
    ) {
      if (!comment && /\b(buildNpmPackage|fetchNpmDeps)\s*\{/.test(line))
        releases.set(at, undefined);
      leftover(
        'buildNpmPackage call sites (build with stdenvNoCC.mkDerivation, fetchBunDeps with os = "*"; cpu = "*" and bunConfigHook: projects-sdk docs/toolchain.md, "A Bun project\'s release")',
        `${at}: ${line.trim()}`,
      );
    } else if (
      handMadeShell &&
      (/(?<![\w.-])((pkgs\.)?(nodejs(-slim)?|pnpm)_\d+|pkgs\.(nodejs(-slim)?|pnpm))(?![\w.-])/.test(
        line,
      ) ||
        (withPkgs && /(?<![\w.-])nodejs(-slim)?(?![\w.-])/.test(line.replace(/#.*/, ""))))
    ) {
      leftover(
        `Node or pnpm from nixpkgs (take the SDK's toolchain instead, as \`builtins.attrValues (projects-sdk.lib.toolchain { inherit pkgs; root = ./.;${repoNeedsNode ? " realNode = true;" : ""} })\`)`,
        `${at}: ${line.trim()}`,
      );
    } else if (
      file.endsWith(".nix") &&
      !comment &&
      (pnpmCommand.test(line) || /(^|[\s;&|("'])node\s+\S/.test(line)) &&
      inProcess(text, start)
    ) {
      leftover(
        "devenv processes that run pnpm or node (`bun run <script>`, `bun run --filter <package> <script>`, `bun <file>`)",
        `${at}: ${line.trim()}`,
      );
    } else if (tasks.some((t) => t.line === i + 1)) {
      for (const task of tasks.filter((t) => t.line === i + 1 && t.lacks.length > 0)) {
        leftover(
          "devenv tasks that install dependencies, with what they lack (as hopwatch#18 has it)",
          `${at}: ${line.trim()} (lacks ${task.lacks.join("; ")})`,
        );
      }

      if (mentionsPnpm) mention();
    } else if (mentionsPnpm) {
      mention();
    }
  });
}

for (const [file, lines] of mentions) {
  leftover("Other mentions of pnpm", `${file}:${lines.join(",")}`);
}

for (const { path, config, platformBun } of alchemyStacks) {
  const task = calderStacks.get(config);

  const onBun =
    task === undefined ? (alchemyOnBun.get(rootOf(path)) ?? []) : task.bun ? [task.at] : [];

  const stack = `${rel(path)}: ${config}`;

  if (onBun.length === 0) {
    leftover(
      'Alchemy stacks that still run on Node (give the Calder stack or placement `runner: "bun"`, run the CLI as `bun alchemy`, and add @effect/platform-bun at the effect version bun.lock has: Alchemy beta.88 exits 1 under Bun without it)',
      `${stack} (${lockedEffect(path)}${platformBun ? "" : "; no @effect/platform-bun"})`,
    );
  } else if (!platformBun) {
    leftover(
      "Alchemy on Bun without @effect/platform-bun (Alchemy beta.88 exits 1 under Bun without it; add it at the effect version bun.lock has)",
      `${stack} (${lockedEffect(path)}; runs on Bun at ${onBun.join(", ")})`,
    );
  }
}

const depsHashCommand = (root: string | undefined) => {
  if (root === undefined) return undefined;
  const manifest = join(root, "package.json");

  if (
    !roots.includes(root) ||
    !migratedManifests.has(manifest) ||
    !existsSync(join(root, "bun.lock"))
  )
    return undefined;
  const lockPath = join(repo, "flake.lock");

  if (!existsSync(lockPath)) return undefined;
  const lock: Lock = JSON.parse(read(lockPath));
  const sdk = sdkInput(lock)?.[1];
  const nixpkgs = rootInputs(lock).get("nixpkgs");

  if (sdk === undefined || nixpkgs === undefined) return undefined;
  const ref = lock.nodes[sdk]?.original?.["ref"];

  const version = /^v?(\d+)\.(\d+)\.(\d+)$/
    .exec(ref ?? "")
    ?.slice(1)
    .map(Number);

  if (version === undefined || olderThanSdk(version)) return undefined;

  const manifests = [...migratedManifests].filter((path) => rootOf(path) === root);

  // Local dependencies need their directories in src, such as Calder's sdk/tsconfig.
  for (const path of manifests) {
    const member = readManifest(path);

    if (
      dependencyFields.some((field) =>
        Object.values(member[field] ?? {}).some((range) => /^(?:file:|link:|\.\.?\/)/.test(range)),
      )
    )
      return undefined;
  }

  const patches = Object.values(readManifest(manifest).patchedDependencies ?? {});

  const sources = [
    ...manifests.map((path) => relative(root, path)),
    "bun.lock",
    ...(existsSync(join(root, "bunfig.toml")) ? ["bunfig.toml"] : []),
    ...patches,
  ];

  // The command is both shell and Nix source. Use the manual instructions for other names.
  if (
    ![sdk, nixpkgs, rel(root), ...sources].every(
      (part) => /^[\w@.+/-]+$/.test(part) && !part.split("/").includes(".."),
    )
  )
    return undefined;
  const fileset = sources.map((file) => `(root + "/${file}")`).join(" ");

  return `nix build --no-link --impure --expr 'let lock = builtins.fromJSON (builtins.readFile ./flake.lock); input = node: builtins.fetchTree lock.nodes.\${node}.locked; pkgs = import "\${input "${nixpkgs}"}" { }; root = ./. + "/${rel(root)}"; in (pkgs.callPackage "\${input "${sdk}"}/lib/fetch-bun-deps.nix" { }) { pname = "deps"; version = "0"; src = pkgs.lib.fileset.toSource { inherit root; fileset = pkgs.lib.fileset.unions [ ${fileset} ]; }; os = "*"; cpu = "*"; hash = ""; }' 2>&1 | grep 'got:'`;
};

for (const [at, root] of releases) {
  leftover(
    `fetchBunDeps hash for the release at ${at} (one for every system with os = "*" and cpu = "*", since projects-sdk ${sdkTag}; run in the repository)`,
    depsHashCommand(root) ??
      'set the fetchBunDeps call\'s hash to "", build the release once and copy the hash after `got:`',
  );
}

const tsconfigsOutsidePackages = files.filter(
  (file) =>
    file.endsWith("tsconfig.json") &&
    !file.startsWith(".calder/") &&
    !existsSync(join(repo, dirname(file), "package.json")),
);

for (const file of tsconfigsOutsidePackages) {
  leftover("tsconfig.json outside a package root (types not touched)", file);
}

printReport();
