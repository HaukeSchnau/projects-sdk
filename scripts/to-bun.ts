// Moves one repository from pnpm to Bun: `bun scripts/to-bun.ts <repo-dir>`. See scripts/README.md.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface Manifest {
  [field: string]: Json | undefined;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  imports?: Record<string, Json>;
  engines?: Record<string, string>;
  workspaces?:
    | string[]
    | {
        packages?: string[];
        catalog?: Record<string, string>;
        catalogs?: Record<string, Record<string, string>>;
      };
  trustedDependencies?: string[];
}

/** The pnpm-workspace.yaml settings this script reads. The others go to the report. */
interface PnpmWorkspace {
  [setting: string]: Json | undefined;
  allowBuilds?: Record<string, boolean>;
  onlyBuiltDependencies?: string[];
  minimumReleaseAgeExclude?: string[];
}

const ownPackages = ["@schnau/tsconfig", "@schnau/oxlint"];
const workspaceField = (m: Manifest) => (Array.isArray(m.workspaces) ? {} : (m.workspaces ?? {}));

const workspacePatterns = (m: Manifest) =>
  Array.isArray(m.workspaces) ? m.workspaces : m.workspaces?.packages;

// Settings that `bun pm migrate` copies into package.json, and where it puts them.
const migrated = {
  packages: workspacePatterns,
  catalog: (m: Manifest) => workspaceField(m).catalog,
  catalogs: (m: Manifest) => workspaceField(m).catalogs,
  overrides: (m: Manifest) => m["overrides"],
  patchedDependencies: (m: Manifest) => m["patchedDependencies"],
};

// Settings this script maps, and pnpm's own guard, which means nothing to Bun.
const handled = new Set([
  ...Object.keys(migrated),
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

const rel = (path: string) => relative(repo, path) || ".";
const read = (path: string) => readFileSync(path, "utf8");
const readManifest = (path: string): Manifest => JSON.parse(read(path));

const writeManifest = (path: string, manifest: Manifest) =>
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);

const run = (cmd: string[], cwd: string) => {
  console.log(`$ (cd ${rel(cwd)} && ${cmd.join(" ")})`);
  const result = Bun.spawnSync(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] });

  if (result.exitCode !== 0) {
    console.error(`${cmd.join(" ")} exited with ${result.exitCode}`);
    process.exit(1);
  }
};

const git = (...args: string[]) =>
  Bun.spawnSync(["git", "-C", repo, ...args])
    .stdout.toString()
    .split("\n")
    .filter((line) => line !== "");

// Tracked and untracked files that git doesn't ignore, so node_modules never counts.
const files = git("ls-files", "--cached", "--others", "--exclude-standard").filter((file) =>
  existsSync(join(repo, file)),
);

// Every directory with its own lockfile installs on its own, such as a deploy stack.
const roots = [
  ...new Set([
    repo,
    ...files
      .filter((file) => /(^|\/)(pnpm-lock\.yaml|bun\.lock)$/.test(file))
      .map((file) => dirname(join(repo, file))),
  ]),
];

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

const isExpoApp = (manifest: Manifest) =>
  manifest.dependencies?.["expo"] !== undefined || manifest.devDependencies?.["expo"] !== undefined;

// Bun takes only a bare name or an exact `name@version`.
const bunExclude = /^(@[^/@\s]+\/)?[^/@\s*]+(@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)?$/;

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

const changedFiles = new Set<string>();
const edited = new Set<Manifest>();

// Every manifest as it was, to format the ones `bun pm migrate`, `bun install` or this script change.
const manifestsBefore = new Map(
  files
    .filter((file) => /(^|\/)package\.json$/.test(file))
    .map((file) => [join(repo, file), read(join(repo, file))]),
);

const migrateRoot = async (root: string) => {
  const manifestPath = join(root, "package.json");
  const lockfile = join(root, "pnpm-lock.yaml");
  const workspaceFile = join(root, "pnpm-workspace.yaml");
  const workspaceText = existsSync(workspaceFile) ? read(workspaceFile) : "";

  const workspace: PnpmWorkspace =
    workspaceText === "" ? {} : ((await import(workspaceFile)).default ?? {});

  if (existsSync(lockfile)) {
    run(["bun", "pm", "migrate"], root);
    const manifest = readManifest(manifestPath);

    for (const [setting, field] of Object.entries(migrated)) {
      if (workspace[setting] !== undefined && field(manifest) === undefined) {
        leftover(
          "pnpm-workspace.yaml settings `bun pm migrate` didn't copy",
          `${rel(workspaceFile)}: ${setting}`,
        );
      }
    }

    for (const [setting, value] of Object.entries(workspace)) {
      if (!handled.has(setting)) {
        leftover(
          "pnpm settings with no Bun equivalent",
          `${rel(workspaceFile)}: ${setting}: ${JSON.stringify(value)}`,
        );
      }
    }

    const comments = workspaceText
      .split("\n")
      .filter((line) => line.trimStart().startsWith("#")).length;

    if (comments > 0) {
      leftover(
        "Comments package.json can't carry",
        `${rel(workspaceFile)} had ${comments} comment lines; move the ones that still matter`,
      );
    }
  }

  rmSync(lockfile, { force: true });
  rmSync(workspaceFile, { force: true });

  const dirs = workspaceDirs(root, readManifest(manifestPath));
  const rootManifest = readManifest(manifestPath);

  const bunfig = join(root, "bunfig.toml");

  if (!existsSync(bunfig)) {
    const excludes = [...ownPackages];

    for (const entry of workspace.minimumReleaseAgeExclude ?? []) {
      if (!bunExclude.test(entry)) {
        leftover(
          "minimumReleaseAgeExclude entries Bun can't take (dropped)",
          `${rel(workspaceFile)}: ${entry}`,
        );
      } else if (!excludes.includes(entry)) {
        excludes.push(entry);
      }
    }

    writeFileSync(
      bunfig,
      [
        "[install]",
        "# A release installs once it is a day old. The excluded packages install the day they come out.",
        "minimumReleaseAge = 86400",
        "minimumReleaseAgeExcludes = [",
        ...excludes.map((name) => `  "${name}",`),
        "]",
        "",
      ].join("\n"),
    );
    changedFiles.add(bunfig);
  } else if (!read(bunfig).includes("minimumReleaseAge")) {
    leftover("bunfig.toml without minimumReleaseAge", rel(bunfig));
  }

  if (rootManifest.trustedDependencies === undefined) {
    const allowed = [
      ...Object.entries(workspace.allowBuilds ?? {})
        .filter(([, allow]) => allow)
        .map(([name]) => name),
      ...(workspace.onlyBuiltDependencies ?? []),
    ];

    // allowBuilds may name `pkg@version`; trustedDependencies takes names.
    rootManifest.trustedDependencies = [
      ...new Set(allowed.map((name) => name.replace(/(?<=.)@.*$/, ""))),
    ].toSorted();
    edited.add(rootManifest);
  }

  const catalog = workspaceField(rootManifest).catalog;

  for (const dir of dirs) {
    const path = join(dir, "package.json");
    const manifest = dir === root ? rootManifest : readManifest(path);

    if (manifest["packageManager"] !== undefined) {
      delete manifest["packageManager"];
      edited.add(manifest);
    }

    if (manifest.engines?.["node"] !== undefined && manifest.private === true) {
      leftover(
        "engines.node in private packages (the conventions keep it for npm libraries only)",
        `${rel(path)}: ${manifest.engines["node"]}`,
      );
    }

    for (const [script, command] of Object.entries(manifest.scripts ?? {})) {
      if (/\bpnpm\b/.test(command)) {
        leftover("Scripts that call pnpm", `${rel(path)}: ${script}: ${command}`);
      }
    }

    const tsconfigPath = join(dir, "tsconfig.json");
    const hasTsconfig = existsSync(tsconfigPath);
    let tsconfig = hasTsconfig ? read(tsconfigPath) : "";
    const typesList = /"types"\s*:\s*\[(?<list>[^\]]*)\]/.exec(tsconfig)?.groups?.["list"];

    const types =
      typesList === undefined
        ? undefined
        : [...typesList.matchAll(/"(?<name>[^"]+)"/g)].map((m) => m.groups?.["name"]);

    const hashImporter = files.find(
      (file) =>
        /\.(ts|tsx|mts|cts|js|jsx|mjs)$/.test(file) &&
        packageDir(join(repo, file)) === dir &&
        /["']#\//.test(read(join(repo, file))),
    );

    if (hashImporter !== undefined) {
      if (manifest.imports?.["#/*"] !== "./src/*") {
        leftover(
          '`#/` imports without `"#/*": "./src/*"` in package.json imports',
          `${hashImporter} (${rel(path)} imports: ${JSON.stringify(manifest.imports ?? {})})`,
        );
      } else if (!hasTsconfig) {
        leftover("`#/` imports without a tsconfig.json to mirror them", rel(dir));
      } else if (!/"paths"\s*:/.test(tsconfig)) {
        tsconfig = addCompilerOption(
          tsconfig,
          "paths",
          `{ "#/*": ["./src/*"] }`,
          `// Mirrors package.json "imports" for Bun, which rejects "#/" imports (1.4.5).`,
        );
      } else if (!/"#\/\*"\s*:/.test(tsconfig)) {
        leftover("tsconfig paths to extend with `#/*` by hand", rel(tsconfigPath));
      }
    }

    if (hasTsconfig && !isExpoApp(manifest)) {
      if (types === undefined) {
        tsconfig = addCompilerOption(tsconfig, "types", `["bun"]`);
      } else if (types.length === 0) {
        leftover("tsconfig types: [] left without bun (no runtime globals)", rel(tsconfigPath));
      } else if (!types.includes("bun")) {
        tsconfig = tsconfig.replace(
          /("types"\s*:\s*\[)([^\]]*?)(\s*\])/,
          (_, open: string, inner: string, close: string) => `${open}${inner}, "bun"${close}`,
        );
      }

      const usesBunTypes = types === undefined || types.length > 0;

      if (usesBunTypes && manifest.devDependencies?.["@types/bun"] === undefined) {
        if (catalog !== undefined && catalog["@types/bun"] === undefined) {
          catalog["@types/bun"] = typesBunRange;
          edited.add(rootManifest);
        }

        manifest.devDependencies = {
          ...manifest.devDependencies,
          "@types/bun": catalog === undefined ? typesBunRange : "catalog:",
        };
        edited.add(manifest);
      }
    }

    if (hasTsconfig && tsconfig !== read(tsconfigPath)) {
      writeFileSync(tsconfigPath, tsconfig);
      changedFiles.add(tsconfigPath);
    }

    if (dir !== root && edited.has(manifest)) writeManifest(path, manifest);
  }

  if (edited.has(rootManifest)) writeManifest(manifestPath, rootManifest);

  // `bun pm migrate` leaves bun.lock behind the overrides it copies, and the edits above add
  // @types/bun. Without this install a frozen one fails with "overrides in package.json changed
  // since bun.lock was saved".
  run(["bun", "install"], root);
};

for (const root of roots) await migrateRoot(root);

for (const [path, text] of manifestsBefore) {
  if (read(path) !== text) changedFiles.add(path);
}

const allManifests = roots.flatMap((root) =>
  workspaceDirs(root, readManifest(join(root, "package.json"))).map((dir) =>
    readManifest(join(dir, "package.json")),
  ),
);

const needsNode = allManifests.some(
  (m) =>
    isExpoApp(m) ||
    m.dependencies?.["electron"] !== undefined ||
    m.devDependencies?.["electron"] !== undefined ||
    m.private !== true,
);

const toolchainPath = join(repo, "nix/toolchain.nix");

if (existsSync(toolchainPath)) {
  const text = read(toolchainPath);
  const call = /import "\$\{sdk\}\/lib\/toolchain\.nix" \{[^}]*\}/;

  if (call.test(text)) {
    const args = ["inherit pkgs;", "root = ../.;", ...(needsNode ? ["realNode = true;"] : [])];

    const rewritten = text
      .replace(
        call,
        `import "\${sdk}/lib/toolchain.nix" {\n${args.map((a) => `  ${a}`).join("\n")}\n}`,
      )
      // The SDK provides bun.
      .replace(/^\s*inherit \(pkgs\) bun;\n/m, "")
      .replace(/\n\/\/ \{\s*\}\n?$/, "\n");

    if (rewritten !== text) writeFileSync(toolchainPath, rewritten);
  } else {
    leftover("nix/toolchain.nix in a shape this script doesn't know", rel(toolchainPath));
  }
}

const ciPath = join(repo, ".calder/ci.ts");

if (existsSync(ciPath)) {
  const text = read(ciPath);
  let rewritten = text.replaceAll("Pnpm.install(", "Bun.install(");
  rewritten = rewritten.replace(
    /import \{([^}]*)\} from "@calder-ci\/std";/,
    (_, names: string) => {
      const list = names
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n !== "");

      const usesPnpm = /\bPnpm\./.test(rewritten);
      const next = list.filter((n) => n !== "Pnpm" || usesPnpm);

      if (!next.includes("Bun")) next.push("Bun");

      return `import { ${next.toSorted().join(", ")} } from "@calder-ci/std";`;
    },
  );

  if (rewritten !== text) {
    writeFileSync(ciPath, rewritten);
    changedFiles.add(ciPath);
  }

  rewritten.split("\n").forEach((line, i) => {
    if (/Bun\.install\(.*\bplatform\s*:/.test(line)) {
      leftover(
        "Bun.install calls with `platform`, which it doesn't take",
        `${rel(ciPath)}:${i + 1}`,
      );
    }

    if (/\bPnpm\./.test(line))
      leftover("Pnpm references left in .calder/ci.ts", `${rel(ciPath)}:${i + 1}`);
  });
}

// oxfmt rejects the package.json that `bun pm migrate` writes, and the edits above don't format.
if (changedFiles.size > 0) {
  const vp = join(repo, "node_modules/.bin/vp");
  const targets = [...changedFiles].map(rel);

  if (existsSync(vp)) run([vp, "fmt", ...targets], repo);
  else for (const file of targets) leftover("Files to format by hand (no vp)", file);
}

const npmrcKey = /^\s*([^=#;\s]+)\s*=/;

for (const root of roots) {
  const npmrc = join(root, ".npmrc");

  if (!existsSync(npmrc)) continue;

  for (const line of read(npmrc).split("\n")) {
    const key = npmrcKey.exec(line)?.[1];

    if (key !== undefined && !/(^registry$|:registry$|^\/\/.*:_authToken$)/.test(key)) {
      leftover(".npmrc settings Bun may not read", `${rel(npmrc)}: ${line.trim()}`);
    }
  }
}

// Every tracked text file, after the edits above, for what only a person can move.
const mentions = new Map<string, number[]>();

for (const file of git("ls-files")) {
  const path = join(repo, file);

  if (!existsSync(path) || /(^|\/)(bun\.lock|pnpm-lock\.yaml)$/.test(file)) continue;
  const bytes = readFileSync(path);

  if (bytes.length > 1_000_000 || bytes.includes(0)) continue;
  bytes
    .toString("utf8")
    .split("\n")
    .forEach((line, i) => {
      const at = `${file}:${i + 1}`;

      if (/\b(fetchPnpmDeps|pnpmConfigHook)\b/.test(line)) {
        leftover("fetchPnpmDeps and pnpmConfigHook call sites", `${at}: ${line.trim()}`);
      } else if (file.endsWith(".nix") && /pnpm-(lock|workspace)\.yaml/.test(line)) {
        leftover("Nix files that name pnpm files", `${at}: ${line.trim()}`);
      } else if (
        file.endsWith(".nix") &&
        /make(Binary)?Wrapper/.test(line) &&
        /\bnode(js[\w-]*)?\b/.test(line)
      ) {
        leftover("makeWrapper lines that use node", `${at}: ${line.trim()}`);
      } else if (/\bpnpm\b/i.test(line)) {
        mentions.set(file, [...(mentions.get(file) ?? []), i + 1]);
      }
    });
}

for (const [file, lines] of mentions) {
  leftover("Other mentions of pnpm", `${file}:${lines.join(",")}`);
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

console.log(`\nLeftovers for ${repo}:`);

if (report.size === 0) console.log("  none");

for (const [heading, lines] of report) {
  console.log(`\n${heading}:`);

  for (const line of lines) console.log(`  ${line}`);
}
