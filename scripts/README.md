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
stack. A second run changes nothing.

In each such directory it:

1. Runs `bun pm migrate`, which copies workspaces, catalog, overrides and patches into
   `package.json`, then deletes `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `packageManager`.
2. Writes `bunfig.toml` with a one-day `minimumReleaseAge`, excluding `@schnau/tsconfig`,
   `@schnau/oxlint` and the `minimumReleaseAgeExclude` entries that Bun accepts.
3. Sets `trustedDependencies` to the `allowBuilds` entries that were `true`, or to `[]`.
4. Mirrors `#/*` imports into tsconfig `paths`, and adds `"bun"` to `types` and `@types/bun` to
   the devDependencies of each package except Expo apps.
5. Runs `bun install`, so `bun.lock` matches the overrides. Without it, a frozen install fails.

Then it points `nix/toolchain.nix` at the SDK's toolchain (`realNode = true` for Expo, Electron or
a package published to npm), switches `.calder/ci.ts` from `Pnpm.install` to `Bun.install`, and
formats every file it changed with `vp fmt`.

It ends with a report of what it couldn't map: pnpm settings with no Bun equivalent, comments lost
with `pnpm-workspace.yaml`, `fetchPnpmDeps` call sites, Nix files and scripts that use pnpm or
node, and every other mention of pnpm. Work through the report by hand, then run `bun run check`.
