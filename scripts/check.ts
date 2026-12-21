import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import { has, type Json, type Manifest, needsNode, notOwn } from "./manifest.ts";

const rules = {
  "pnpm-files":
    "move the install root to Bun with scripts/to-bun.ts, which deletes pnpm's files; delete an npm or yarn lockfile",
  "package-manager": "drop packageManager: Bun doesn't read it, and Vite+ finds Bun from bun.lock",
  "fetch-pnpm-deps":
    'fetchBunDeps with os = "*"; cpu = "*" and bunConfigHook (projects-sdk docs/toolchain.md, "A Bun project\'s release")',
  "calder-pnpm": "Bun.install from @calder-ci/std, with the same options",
  bunfig:
    "bunfig.toml beside bun.lock with [install] minimumReleaseAge = 86400 and @schnau/tsconfig and @schnau/oxlint in minimumReleaseAgeExcludes",
  "trusted-dependencies":
    "trustedDependencies in the install root's package.json: the packages whose install scripts must run, or []",
  tsc: "vp check type-checks; a check or emit it can't replace runs tsrs from a tsrs devDependency",
  typescript:
    "drop typescript: tsrs type-checks. Keep it only for a tool that loads it, such as typescript-eslint or astro check",
  "node-script": "bun <file>: Bun runs TypeScript itself",
  "release-without-fetch-bun-deps":
    'build the release\'s node_modules with fetchBunDeps (os = "*"; cpu = "*") and bunConfigHook, as projects-sdk docs/toolchain.md says',
};

type Rule = keyof typeof rules;

interface Finding {
  rule: Rule;
  file: string;
  line: number;
  detail: string;
}

interface Exemption {
  repo: string;
  rule?: Rule;
  path?: string;
  reason: string;
}

const isRule = (name: string): name is Rule => Object.hasOwn(rules, name);

const isText = (value: Json | undefined): value is string =>
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the exemptions file arrives as JSON, and this is where it is decoded.
  typeof value === "string" && value.trim() !== "";

const exemptionKeys = new Set(["repo", "rule", "path", "reason"]);

const parseExemptions = (path: string): Exemption[] | string => {
  const entries: Json = JSON.parse(readFileSync(path, "utf8"));

  if (!Array.isArray(entries)) return `${path}: expected an array of exemptions`;

  const exemptions: Exemption[] = [];

  for (const [index, entry] of entries.entries()) {
    const at = `${path}[${index}]`;

    if (!(entry instanceof Object) || Array.isArray(entry)) return `${at}: expected an object`;

    // A misspelled `rule` or `path` would otherwise skip the whole repository.
    const unknown = Object.keys(entry).filter((key) => !exemptionKeys.has(key));

    if (unknown.length > 0) return `${at}: unknown keys ${unknown.join(", ")}`;

    const { repo, rule, path: prefix, reason } = entry;

    if (!isText(repo) || !isText(reason)) return `${at}: an exemption needs a repo and a reason`;

    const known = isText(rule) && isRule(rule) ? rule : undefined;

    if (rule !== undefined && known === undefined) {
      return `${at}: unknown rule ${JSON.stringify(rule)}`;
    }

    const under = isText(prefix) ? prefix : undefined;

    if (prefix !== undefined && under === undefined) return `${at}: path must be a string`;

    exemptions.push({ repo, rule: known, path: under, reason });
  }

  return exemptions;
};

const skipped = new Set([".git", ".jj", "node_modules", ".direnv", ".devenv"]);

const gitFiles = (repo: string, ...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", repo, "ls-files", "-z", ...args]);

  if (result.exitCode !== 0) {
    console.error(
      `git ls-files exited with ${result.exitCode} in ${repo}: ${result.stderr.toString().trim()}`,
    );
    process.exit(1);
  }

  return result.stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "");
};

const listFiles = (repo: string): string[] => {
  // git's index also names the files a sparse checkout leaves out of the working tree.
  if (existsSync(join(repo, ".git"))) {
    const deleted = new Set(gitFiles(repo, "--deleted"));

    return gitFiles(repo, "--cached", "--others", "--exclude-standard").filter(
      (file) => !deleted.has(file),
    );
  }

  const walk = (dir: string): string[] =>
    readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;

      if (entry.isDirectory()) return skipped.has(entry.name) ? [] : walk(path);

      return [path];
    });

  return walk("");
};

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

const keyLine = (text: string, key: string, after?: string) => {
  const from = after === undefined ? 0 : Math.max(text.indexOf(`"${after}"`), 0);
  const at = text.indexOf(`"${key}"`, from);

  return at === -1 ? 1 : lineOf(text, at);
};

const tscCommand = /(^|[\s;&|("'`/])tsc(?=$|[\s;&|)"'`])/;

const nodeOnTs =
  /(^|[\s;&|(])(node|tsx)\s+(?:-[\w-]+(?:=\S+)?\s+)*(\S+\.(?:ts|mts|cts|tsx))(?=$|[\s;&|)])/;

const typescriptLoaders = ["typescript-eslint", "@typescript-eslint/parser", "@astrojs/check"];

const releaseAge = (bunfig: string) => {
  let config: unknown;

  try {
    config = Bun.TOML.parse(bunfig);
  } catch {
    return 0;
  }

  const install = config instanceof Object && "install" in config ? config.install : undefined;

  return install instanceof Object && "minimumReleaseAge" in install
    ? Number(install.minimumReleaseAge)
    : 0;
};

const checkRepo = (repo: string): Finding[] => {
  const files = listFiles(repo).filter((file) => !notOwn.test(file));
  const fileSet = new Set(files);
  const read = (file: string) => readFileSync(join(repo, file), "utf8");
  const findings: Finding[] = [];

  const found = (rule: Rule, file: string, line: number, detail: string) =>
    findings.push({ rule, file, line, detail });

  const bunRoots = new Set(files.filter((f) => basename(f) === "bun.lock").map((f) => dirname(f)));

  for (const file of files) {
    const name = basename(file);

    if (
      ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package-lock.json", "yarn.lock"].includes(name)
    ) {
      found("pnpm-files", file, 1, name);
    }
  }

  for (const root of bunRoots) {
    const bunfig = posix.join(root, "bunfig.toml");
    const lock = posix.join(root, "bun.lock");

    if (!fileSet.has(bunfig)) found("bunfig", lock, 1, "no bunfig.toml beside bun.lock");
    else if (!(releaseAge(read(bunfig)) >= 86400)) {
      found("bunfig", bunfig, 1, "[install] minimumReleaseAge is under a day");
    }
  }

  for (const file of files.filter((f) => basename(f) === "package.json")) {
    const text = read(file);
    let manifest: Manifest;

    try {
      manifest = JSON.parse(text);
    } catch {
      continue;
    }

    if (manifest["packageManager"] !== undefined) {
      found(
        "package-manager",
        file,
        keyLine(text, "packageManager"),
        `packageManager: ${JSON.stringify(manifest["packageManager"])}`,
      );
    }

    if (bunRoots.has(dirname(file)) && manifest.trustedDependencies === undefined) {
      found("trusted-dependencies", file, 1, "no trustedDependencies");
    }

    const onBun = !needsNode(manifest) && !has(manifest, "@effect/platform-node");

    for (const [script, command] of Object.entries(manifest.scripts ?? {})) {
      const line = keyLine(text, script, "scripts");

      if (tscCommand.test(command)) found("tsc", file, line, `${script}: ${command}`);

      if (onBun && nodeOnTs.test(command))
        found("node-script", file, line, `${script}: ${command}`);
    }

    const loader = typescriptLoaders.find((t) => has(manifest, t));

    for (const field of ["dependencies", "devDependencies", "optionalDependencies"] as const) {
      if (loader !== undefined || manifest[field]?.["typescript"] === undefined) continue;

      found("typescript", file, keyLine(text, "typescript", field), `${field}: typescript`);
    }
  }

  let fetchesBunDeps = false;
  let fetchesPnpmDeps = false;
  let release: Finding | undefined;

  for (const file of files.filter((f) => f.endsWith(".nix"))) {
    const text = read(file);
    const derivation = /\b(mkDerivation|runCommand\w*)\b/.test(text);

    if (/\bfetchBunDeps\b|fetch-bun-deps\.nix/.test(text)) fetchesBunDeps = true;

    text.split("\n").forEach((line, i) => {
      if (/^\s*#/.test(line)) return;

      if (/\b(fetchPnpmDeps|pnpmConfigHook)\b/.test(line)) {
        fetchesPnpmDeps = true;
        found("fetch-pnpm-deps", file, i + 1, line.trim());
      }

      if (tscCommand.test(line)) found("tsc", file, i + 1, line.trim());

      if (release === undefined && derivation && /\bnode_modules\b|\bbun\s+install\b/.test(line)) {
        release = {
          rule: "release-without-fetch-bun-deps",
          file,
          line: i + 1,
          detail: line.trim(),
        };
      }
    });
  }

  if (bunRoots.size > 0 && !fetchesBunDeps && !fetchesPnpmDeps && release !== undefined) {
    findings.push(release);
  }

  if (fileSet.has(".calder/ci.ts")) {
    const ci = read(".calder/ci.ts");

    ci.split("\n").forEach((line, i) => {
      if (!/^\s*(\/\/|\*)/.test(line) && /\bPnpm\.install\(/.test(line)) {
        found("calder-pnpm", ".calder/ci.ts", i + 1, line.trim());
      }
    });

    for (const command of ci.matchAll(/\bcmd`([^`]*)`/g)) {
      const start = ci.lastIndexOf("\n", command.index) + 1;

      if (/^\s*(\/\/|\*)/.test(ci.slice(start, command.index))) continue;

      command[1]?.split("\n").forEach((line, i) => {
        if (tscCommand.test(line)) {
          found("tsc", ".calder/ci.ts", lineOf(ci, command.index) + i, line.trim());
        }
      });
    }
  }

  return findings;
};

export const check = (args: string[]): number => {
  const flag = args.indexOf("--exemptions");
  const exemptionsPath = flag === -1 ? undefined : args[flag + 1];
  const repos = args.filter((_, i) => flag === -1 || (i !== flag && i !== flag + 1));

  if (repos.length === 0 || (flag !== -1 && exemptionsPath === undefined)) {
    console.error("usage: bun scripts/to-bun.ts --check [--exemptions <file>] <repo-dir>...");

    return 2;
  }

  const exemptions = exemptionsPath === undefined ? [] : parseExemptions(exemptionsPath);

  if (!Array.isArray(exemptions)) {
    console.error(exemptions);

    return 2;
  }

  let errors = 0;

  for (const dir of repos.map((r) => resolve(r))) {
    const name = basename(dir);
    const own = exemptions.filter((e) => e.repo === name);
    const whole = own.find((e) => e.rule === undefined && e.path === undefined);

    if (whole !== undefined) {
      console.log(`${name}: skipped (${whole.reason})`);
      continue;
    }

    const exempt = (f: Finding) =>
      own.find(
        (e) =>
          (e.rule === undefined || e.rule === f.rule) &&
          (e.path === undefined || f.file.startsWith(e.path)),
      );

    const findings = checkRepo(dir).map((f) => ({ ...f, exemption: exempt(f) }));
    const failing = findings.filter((f) => f.exemption === undefined).length;

    errors += failing;
    console.log(failing === 0 ? `${name}: ok` : `${name}: ${failing} errors`);

    for (const f of findings) {
      console.log(
        `  ${f.exemption === undefined ? "error" : "exempt"} ${name}/${f.file}:${f.line} [${f.rule}] ${f.detail}`,
      );
      console.log(
        `    ${f.exemption === undefined ? `fix: ${rules[f.rule]}` : `why: ${f.exemption.reason}`}`,
      );
    }
  }

  return errors === 0 ? 0 : 1;
};
