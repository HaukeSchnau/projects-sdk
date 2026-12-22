# scripts

## to-bun.ts

Moves one repository from pnpm to Bun, so each repository's pull request makes the same mechanical
edits and review covers only what the script reports. The target is the TypeScript conventions in
fleet's `typescript-conventions` skill.

Run it with a Bun and a Node from outside the repository's dev shell, taken from the
repository's own nixpkgs so that `bun.lock` and the `@types/bun` range match the Bun it builds
with. The script formats with `vp`, which needs Node:

```sh
nix shell --inputs-from <repo-dir> nixpkgs#bun nixpkgs#nodejs -c bun <projects-sdk>/scripts/to-bun.ts <repo-dir>
```

The repository's own dev shell breaks once the script drops `packageManager`: an SDK older than
v0.7.0 throws on a `package.json` without an exact pnpm version until the pins in the report move.

The script has no dependencies, so any checkout of projects-sdk runs it without an install. It
handles the repository root and every other directory with its own lockfile, such as a `deploy/`
stack. It skips a root with no dependencies, workspace or pnpm lockfile. It also skips lockfiles
under `.repos/`, `fixtures/` and `examples/`, and a directory that HEAD already installs with Bun,
such as a test fixture with its own `bun.lock`. It prints the roots it
migrates first. A second run changes nothing, and a run that stopped at a failed `bun install`
prints the report so far and can run again.

The result needs two things the repository's pins name:

- **projects-sdk v0.8.0 or later** in `flake.nix` and `devenv.yaml`. Older SDKs look for
  `pnpm-lock.yaml` and fail on a Bun project, and from v0.8.0 `fetchBunDeps` gives every system one
  hash. The script moves version pins older than v0.8.0 to it, with `nix flake update` for
  `flake.lock` and `nix flake prefetch` for `devenv.lock`. Each run checks the locked ref against
  the configured version, so rerunning retries a failed update. Check unversioned pins and
  ambiguous SDK inputs by hand.
- **A Calder with calder#249.** `Bun.install` takes `platform` there, and the Expo store builds
  take `packageManager: "bun"`. `Npm.publish` packs with Bun when it finds `bun.lock`.

In each lockfile directory it:

1. Runs `bun pm migrate`, which copies workspaces, catalog, overrides and patches into
   `package.json`, and drops `packageManager`. Bun's migration can't carry a
   workspace's link to the root package (oven-sh/bun#23026), so it migrates without those links
   and `bun install` adds them back. In a repository without workspace packages, it puts each
   catalog range into the dependency or override that names it and drops the `workspaces` block,
   because the conventions use `catalog:` only in monorepos.
2. Writes `bunfig.toml` with a one-day `minimumReleaseAge`, excluding `@schnau/tsconfig`,
   `@schnau/oxlint` and the `minimumReleaseAgeExclude` entries that Bun accepts, each with the
   comment it had in `pnpm-workspace.yaml`. It lays the file out as `vp fmt` does, and after the
   install drops the exclusions that `bun.lock` doesn't name. It preserves an existing Bun config
   unless it matches the generated file. Comments that don't reach the config go to the report.
3. Sets `trustedDependencies` to the package names that `allowBuilds` sets to `true`, or to `[]`.
   A rule for one version or file goes to the report instead of trusting the whole package.
4. Mirrors the package's `#/*` import into tsconfig `paths` when its code imports or exports a
   `#/` specifier. Each package that runs on Bun gets `"bun"` in `types`, in place of `"node"`, and
   `@types/bun`. Expo and Electron apps and packages published to npm (a `name` and no
   `private: true`) run on Node, and so does a package whose code imports `@effect/platform-node`,
   until someone moves it to `@effect/platform-bun`. They keep Node's types, as does a package
   where a Calder `Alchemy.plan`, `deploy` or `destroy` task still runs on Node. A package drops
   `@types/node` only once none of its tsconfigs names `node`, such as a `tools/` one with no
   `package.json` of its own. It leaves an explicit `types: []` alone and reports it. Every
   unpublished package drops `engines.node`.
5. Rewrites the `package.json` scripts: `pnpm run <script>`, `pnpm <script>`,
   `pnpm --filter <package> [run] <script>`, `pnpm exec <bin>` and `pnpm install` take Bun's form,
   and in a package that runs on Bun, `node <file>` and `tsx <file>` become `bun <file>`. A command
   with no sure Bun form, such as `pnpm --filter <package>... build` or
   `node --watch-path=src main.ts`, stays and goes to the report. Scripts that mix quotes or escapes
   with shell separators stay intact. A loader such as `node --import=tsx` keeps `tsx` installed.
6. Gives an override that names the catalog (`"vite@*": "catalog:"`) the catalog's range when no
   dependency names that entry, because knip counts no override as a use of it. Then it drops the
   catalog entries that no dependency names, such as `@types/node` once every package is on Bun.
7. Copies the root's `LICENSE` into each published package without one: `pnpm pack` added it, and
   `bun pm pack` doesn't.
8. Deletes each package's `node_modules` when the root has pnpm's `node_modules/.pnpm`, which
   `bun install` would keep and vitest would resolve stale packages from. Then it runs
   `bun install --ignore-scripts`, so `bun.lock` matches the overrides, and deletes
   `pnpm-lock.yaml` and `pnpm-workspace.yaml`. Without the install, a frozen one fails. The install
   runs no scripts, because the root's `prepare` can start tools, such as a dev shell, from inside
   the migration. `bun pm untrusted` then names the install scripts Bun blocked because
   `trustedDependencies` lacks their package, for the report.

Then it:

- Finds the SDK's toolchain call in every `.nix` file, as `import "${sdk}/lib/toolchain.nix"` or
  `import (inputs.projectSdk + "/lib/toolchain.nix")`, or the flake's `projects-sdk.lib.toolchain { … }`. It adds `realNode = true` when the
  repository needs Node: an Expo or Electron app, or a package published to npm (a `name` and no
  `private: true`). A `// { inherit (pkgs) bun; }` after the call goes, and so does the older
  `{ inherit (...) nodejs; inherit (pkgs) bun; }` around it, with the comment that said only Node
  came from the SDK. It reports calls in other shapes.
- Switches `.calder/ci.ts` from `Pnpm.install` to `Bun.install`, once it has bound `Bun` in the
  `@calder-ci/std` import, and gives `Expo.testflight` and `Expo.playInternal` `packageManager:
  "bun"`. A string that is only `pnpm-lock.yaml` or `pnpm-workspace.yaml`, such as an input in
  `Files.of(...)`, becomes `bun.lock` or `bunfig.toml` when the migration produced that file.
- Formats every JSON, TOML and TypeScript file it changed with `vp fmt`. Without `vp` it writes
  each `package.json` in JSON.stringify's layout and reports the other files as unformatted. It
  leaves fixtures, and any `package.json` outside the packages it migrated, as they are and reports
  them.

It ends with a report of what it couldn't map: pnpm settings with no Bun equivalent, each
`pnpm-workspace.yaml` comment that `package.json` can't carry with the setting it explained, the
pins to check, Nix files and scripts that use pnpm or node, and every other mention of pnpm. In
code and JSON only pnpm as a command or a file counts, so a CV that lists pnpm among its skills
isn't a leftover. Some entries come with the usual fix:

- A `fetchPnpmDeps` call site: `fetchBunDeps` with `os = "*"; cpu = "*"`, so one hash serves every
  system, and `bunConfigHook`, as in [docs/toolchain.md](../docs/toolchain.md#a-bun-projects-release).
  When the script can trace the release's `src` to a migrated install root and find the inputs in
  `flake.lock`, it prints a `nix build` command for that root. Local dependencies such as
  `link:./tsconfig` need more than the manifests. For those or an unknown source, build the
  release with `hash = ""` and copy the hash after `got:`.
- A native addon (a `.node` file) that links libstdc++, such as sharp's: nixpkgs' Bun doesn't load
  libstdc++ as Node does. A Nix package adds its path to the addon's RPATH with `patchelf`, and a
  dev shell sets `LD_LIBRARY_PATH`, as anna#14 does.
- A `.calder/ci.ts` shell line that runs pnpm. `pnpm store path` has no Bun counterpart. An install
  of a commit from before the move, such as quick-checks' base on main, uses the pnpm that the
  commit's `packageManager` names, as Studienbuch#454 does.
- A devenv process that runs pnpm or node: `bun run`, `bun run --filter` or `bun <file>`.
- A `makeWrapper` that runs node: `bun --config=/dev/null --no-env-file <entry>`, because Bun
  otherwise loads the `bunfig.toml` and `.env` of the directory the command runs in.
- An `@effect/platform-node` import: `@effect/platform-bun` at the `effect` version that `bun.lock`
  has, which the entry names. The newest platform-bun can want a newer effect.
- A `prepare` that runs `effect-tsgo patch` without `--no-typescript` in a package with no
  `typescript` dependency. Its `bun install` fails until the flag is there.
- A `package-lock.json` still on disk, or a `buildNpmPackage` call site: delete the npm lockfile, and build with
  `fetchBunDeps` and `bunConfigHook` as for `fetchPnpmDeps`.
- A Nix file that takes `nodejs_24`, `pnpm_11` or another Node or pnpm from nixpkgs without calling
  the SDK, or a bare `nodejs` under `with pkgs;`: the SDK's toolchain call that replaces it.
- A devenv task that installs dependencies, with only what it lacks: `bun install` in place of
  `pnpm install`; removing `node_modules` when `node_modules/.pnpm` exists, because an existing
  checkout keeps pnpm's; and `bun.lock`, `bunfig.toml`, the patch files and a bin Bun links in
  `execIfModified`, in place of pnpm's files. A task that has them all, as hopwatch#18's does, isn't
  reported. Another pnpm command in the task, such as `pnpm run generate`, is a mention of pnpm,
  even on the install's own line.
- An Expo app whose `runtimeVersion` has `policy: "fingerprint"` in `app.json`, `app.config.json`
  or its `app.config.*`: its runtime version changes, because the fingerprint ignored every path
  in pnpm's `node_modules/.pnpm` and now hashes the native modules. It needs new store builds, and
  installed apps get no OTA update until they install one. An `app.config.*` that sets
  `runtimeVersion` another way, doesn't spread the `config` Expo passes it, passes it through a
  call such as `withRuntime({ ...config })`, spreads anything else, or has no static config under
  it, and an `app.json` that isn't JSON, such as one with comments, are reported to check.
- An Alchemy stack that still runs on Node. The script recognizes `alchemy.run.ts`, named
  `export default Alchemy.Stack(...)` configs, and Calder tasks with a literal stack object or a
  shared constant. It resolves `config` relative to `dir` and checks each runner separately.
  Moving a stack to Bun needs Calder's
  `runner: "bun"`, `bun alchemy` in its scripts and docs, and `@effect/platform-bun`. A stack that
  runs on Bun (`runner: "bun"`, or `bun alchemy` or `bun --bun` in a script or doc of the same
  install root) without `@effect/platform-bun` is listed too: Alchemy beta.88 exits 1 under Bun
  without it. `bunx alchemy` doesn't count: with Node on PATH, the bin's Node shebang runs it. A
  library that only depends on Alchemy runs no stack and isn't listed.
- A `process.execPath` use: under Bun it is Bun, so a tool it is handed to runs on Bun. yt-dlp
  doesn't support that, so ralfs-jukebox#10 hands it the toolchain's real Node.
- A server: `Bun.serve` ends a connection that is idle for 10 s, a running request included. A
  raw `Bun.serve`, or `@effect/platform-bun` before 4.1, sets `idleTimeout` (at most 255, as
  Studienbuch#455). `@effect/platform-bun` 4.1 and later sets 0.
- A published package's `publishConfig` fields other than `access`, `registry`, `tag` and
  `provenance`: `bun pm pack` ignores them, so they move into the manifest itself.

It also lists `#!/usr/bin/env node` shebangs and `node` in package.json scripts, but not prose.
Work through the report by hand. Review the trusted dependencies and lifecycle scripts in each
migrated root. Run `bun install --force --frozen-lockfile` there to restore the hooks that
`--ignore-scripts` skipped. Then run `bun run check`.

### --check

`bun scripts/to-bun.ts --check [--exemptions <file>] <repo-dir>...` changes nothing. It reads each
repository and prints every departure from the toolchain the conventions name, with its file, line
and fix, and exits 1 when it finds one. fleet's nightly `bun-conformance` step runs it over every
repository of schnau. It reads only file names, `package.json`, `bunfig.toml`, `.nix` files and
`.calder/ci.ts`, so it also works in a sparse checkout of just those and the `.gitignore` files,
which git reads to list the files. It skips the same fixtures,
examples and vendored checkouts as the migration.

| Rule                             | Error when                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm-files`                     | `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package-lock.json` or `yarn.lock` exists                                                                               |
| `package-manager`                | a `package.json` sets `packageManager`                                                                                                                           |
| `fetch-pnpm-deps`                | a `.nix` file calls `fetchPnpmDeps` or `pnpmConfigHook`, in a TypeScript repository or not                                                                       |
| `calder-pnpm`                    | `.calder/ci.ts` calls `Pnpm.install`                                                                                                                             |
| `bunfig`                         | a directory with `bun.lock` has no `bunfig.toml`, or one whose `[install] minimumReleaseAge` is under 86400                                                      |
| `trusted-dependencies`           | the `package.json` beside a `bun.lock` lacks `trustedDependencies`                                                                                               |
| `tsc`                            | a `package.json` script, a `.nix` file or a `cmd` in `.calder/ci.ts` runs `tsc`                                                                                  |
| `typescript`                     | a package depends on `typescript` without `typescript-eslint` or `@astrojs/check`, which load it                                                                 |
| `node-script`                    | a script runs `node` or `tsx` on a `.ts` file in a package that runs on Bun: not an Expo or Electron app, a published package, or one on `@effect/platform-node` |
| `release-without-fetch-bun-deps` | a repository with `bun.lock` builds a derivation that names `node_modules` or `bun install`, and no `.nix` file uses `fetchBunDeps`                              |

The exemptions file is a JSON array of `{ "repo", "rule"?, "path"?, "reason" }`. `repo` is the
directory's name. An entry with neither `rule` nor `path` skips the repository. Otherwise it
exempts the findings of that rule, under that path prefix, or both, and the output still lists them
with the reason. fleet keeps the list, in `scripts/bun-conformance.json`.
