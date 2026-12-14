# scripts

## to-bun.ts

Moves one repository from pnpm to Bun, so each repository's pull request makes the same mechanical
edits and review covers only what the script reports. The target is the TypeScript conventions in
fleet's `typescript-conventions` skill.

Run it from the repository's dev shell, which provides `bun` and the `node` that `vp` needs:

```sh
bun <projects-sdk>/scripts/to-bun.ts <repo-dir>
```

The script has no dependencies, so any checkout of projects-sdk runs it without an install. It
handles the repository root and every other directory with its own lockfile, such as a `deploy/`
stack, and skips lockfiles under `.repos/`, `fixtures/` and `examples/`. It prints those roots
first. A second run changes nothing, and a run that stopped at a failed `bun install` can run again.

The result needs two things the repository's pins name:

- **projects-sdk v0.7.0 or later** (projects-sdk#14) in `flake.nix` and `devenv.yaml`. Older SDKs
  look for `pnpm-lock.yaml` and fail on a Bun project. The report lists the pins to move.
- **A Calder with calder#249.** `Bun.install` takes `platform` there, and the Expo store builds
  take `packageManager: "bun"`. `Npm.publish` packs with Bun when it finds `bun.lock`.

In each lockfile directory it:

1. Runs `bun pm migrate`, which copies workspaces, catalog, overrides and patches into
   `package.json`, and drops `packageManager`. Bun's migration can't carry a
   workspace's link to the root package (oven-sh/bun#23026), so it migrates without those links
   and `bun install` adds them back.
2. Writes `bunfig.toml` with a one-day `minimumReleaseAge`, excluding `@schnau/tsconfig`,
   `@schnau/oxlint` and the `minimumReleaseAgeExclude` entries that Bun accepts.
3. Sets `trustedDependencies` to the package names that `allowBuilds` sets to `true`, or to `[]`.
   A rule for one version or file goes to the report instead of trusting the whole package.
4. Mirrors the package's `#/*` import into tsconfig `paths`, and adds `"bun"` to `types` and
   `@types/bun` to the devDependencies of each package except Expo apps. It leaves an explicit
   `types: []` alone and reports it.
5. Runs `bun install`, so `bun.lock` matches the overrides, then deletes `pnpm-lock.yaml` and
   `pnpm-workspace.yaml`. Without the install, a frozen one fails.

Then it:

- Finds the SDK's toolchain call in every `.nix` file, as `import "${sdk}/lib/toolchain.nix"` or
  `import (inputs.projectSdk + "/lib/toolchain.nix")`. It adds `realNode = true` when the
  repository needs Node: an Expo or Electron app, or a package published to npm (a `name` and no
  `private: true`). A `// { inherit (pkgs) bun; }` after the call goes, and so does the older
  `{ inherit (...) nodejs; inherit (pkgs) bun; }` around it. It reports calls in other shapes.
- Switches `.calder/ci.ts` from `Pnpm.install` to `Bun.install`, once it has bound `Bun` in the
  `@calder-ci/std` import, and gives `Expo.testflight` and `Expo.playInternal` `packageManager:
  "bun"`.
- Formats every JSON, TOML and TypeScript file it changed with `vp fmt`.

It ends with a report of what it couldn't map: pnpm settings with no Bun equivalent, comments lost
with `pnpm-workspace.yaml`, the pins to move, `fetchPnpmDeps` call sites, Nix files and scripts that
use pnpm or node, and every other mention of pnpm. Work through the report by hand, then run
`bun run check`.
