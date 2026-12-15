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
stack, and skips lockfiles under `.repos/`, `fixtures/` and `examples/`. It prints those roots
first. A second run changes nothing, and a run that stopped at a failed `bun install` prints the
report so far and can run again.

The result needs two things the repository's pins name:

- **projects-sdk v0.7.0 or later** (projects-sdk#14) in `flake.nix` and `devenv.yaml`. Older SDKs
  look for `pnpm-lock.yaml` and fail on a Bun project. The report lists the pins older than
  v0.7.0 to move, and the pins with no version, such as a branch or a commit, to check.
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
   `@schnau/oxlint` and the `minimumReleaseAgeExclude` entries that Bun accepts.
3. Sets `trustedDependencies` to the package names that `allowBuilds` sets to `true`, or to `[]`.
   A rule for one version or file goes to the report instead of trusting the whole package.
4. Mirrors the package's `#/*` import into tsconfig `paths` when its code imports or exports a
   `#/` specifier. Each package except Expo and Electron apps, which run on Node, and packages
   published to npm (a `name` and no `private: true`) gets `"bun"` in `types`, in place of `"node"`, and `@types/bun` in place of
   `@types/node`. It leaves an explicit `types: []` alone and reports it. Every unpublished package
   drops `engines.node`. Published packages keep Node's engine and types, because they ship to
   Node users.
5. Deletes each package's `node_modules` when the root has pnpm's `node_modules/.pnpm`, which
   `bun install` would keep and vitest would resolve stale packages from. Then it runs `bun install`,
   so `bun.lock` matches the overrides, and deletes `pnpm-lock.yaml` and `pnpm-workspace.yaml`.
   Without the install, a frozen one fails. `bun pm untrusted` then names the install scripts Bun
   blocked because `trustedDependencies` lacks their package, for the report.

Then it:

- Finds the SDK's toolchain call in every `.nix` file, as `import "${sdk}/lib/toolchain.nix"` or
  `import (inputs.projectSdk + "/lib/toolchain.nix")`, or the flake's `projects-sdk.lib.toolchain { … }`. It adds `realNode = true` when the
  repository needs Node: an Expo or Electron app, or a package published to npm (a `name` and no
  `private: true`). A `// { inherit (pkgs) bun; }` after the call goes, and so does the older
  `{ inherit (...) nodejs; inherit (pkgs) bun; }` around it, with the comment that said only Node
  came from the SDK. It reports calls in other shapes.
- Switches `.calder/ci.ts` from `Pnpm.install` to `Bun.install`, once it has bound `Bun` in the
  `@calder-ci/std` import, and gives `Expo.testflight` and `Expo.playInternal` `packageManager:
  "bun"`.
- Formats every JSON, TOML and TypeScript file it changed with `vp fmt`. Without `vp` it writes
  each `package.json` in JSON.stringify's layout and reports the other files as unformatted. It
  leaves fixtures, and any `package.json` outside the packages it migrated, as they are and reports
  them.

It ends with a report of what it couldn't map: pnpm settings with no Bun equivalent, comments lost
with `pnpm-workspace.yaml`, the pins to move, Nix files and scripts that use pnpm or node, and
every other mention of pnpm. Some entries come with the usual fix:

- A `fetchPnpmDeps` call site: `fetchBunDeps` with `os = "*"; cpu = "*"`, so one hash serves every
  system, and `bunConfigHook`, as in [docs/toolchain.md](../docs/toolchain.md#a-bun-projects-release).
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
- An Alchemy stack that runs on Bun (`runner: "bun"`, or `bun alchemy` or `bun --bun` in a script
  or doc of the same install root) without `@effect/platform-bun`: Alchemy beta.88 exits 1 under
  Bun without it. `bunx alchemy` doesn't count: with Node on PATH, the bin's Node shebang runs it.

It also lists `#!/usr/bin/env node` shebangs and `node` in package.json scripts, but not prose.
Work through the report by hand, then run `bun run check`.
