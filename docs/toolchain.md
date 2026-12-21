# Toolchain

`lib.toolchain { pkgs, root }` returns the tools a TypeScript project installs and runs with. `root`
is the directory with the project's `package.json` and its lockfile, and the lockfile picks the
tools:

| `root` has                         | Call                                             | Returns            |
| ---------------------------------- | ------------------------------------------------ | ------------------ |
| `pnpm-lock.yaml`                   | `lib.toolchain { pkgs, root }`                   | `{ nodejs, pnpm }` |
| `bun.lock` and no `pnpm-lock.yaml` | `lib.toolchain { pkgs, root }`                   | `{ bun, node }`    |
| `bun.lock` and no `pnpm-lock.yaml` | `lib.toolchain { pkgs, root, realNode = true; }` | `{ bun, nodejs }`  |

- `nodejs` is Node 26 (`nodejs-slim_26`, without npm and corepack).
- `pnpm` is the pnpm that `packageManager` in `package.json` names, fetched from npm
  ([pnpm projects](#pnpm-projects)).
- `bun` is `pkgs.bun`.
- `node` is Bun under the name `node` ([Bun projects](#bun-projects)).

Every attribute is a package for `PATH`, so a dev shell takes `builtins.attrValues` of the set.
Node and Bun come from the `pkgs` a repository passes, so they move with its nixpkgs. That nixpkgs,
in the flake and in devenv, must have `nodejs-slim_26`. An older one fails evaluation on the missing
attribute. A new Node major lands here and reaches a repository when it moves its `projects-sdk`
input to that release and its nixpkgs to one that has it.

A Bun project's Nix release fetches its dependencies with
[`fetchBunDeps` and `bunConfigHook`](#a-bun-projects-release). A pnpm project's release uses nixpkgs'
`fetchPnpmDeps` and `pnpmConfigHook` with the toolchain's `pnpm`.

## Bun projects

Bun installs the dependencies and runs the code. `packageManager` plays no part: Bun doesn't check
it, and Vite+ finds Bun from `bun.lock`.

`node` is a symlink named `node` to Bun. Bun started under that name runs as Node does, so every
`#!/usr/bin/env node` tool, such as `vp` and `vitest`, runs on Bun without a change to its scripts.
`bun run` puts the same kind of symlink on `PATH` when no `node` is there. Bun's Node mode runs
scripts, `-e` and `-p`, and reports Bun's Node version in `process.version`. It rejects `--version`
and `-v`, so `node --version` fails. Use `node -p process.version` instead. It also drops the first
argument after `-e` or `-p` ([oven-sh/bun#40482](https://github.com/oven-sh/bun/issues/40482)):
`node -e 'console.log(process.argv)' a b` sees only `b`. Pass a script's values through an
environment variable or stdin instead.

A project with a tool that needs the real Node passes `realNode = true` and gets `nodejs` in place
of `node`. Expo CLI and Metro, Electron, and the tests of a library published to npm are such tools.

Two tools need a version that runs under Bun:

- **tsrs 7.1.0-rc.3 or later**, as in Vite+ 1.11.0 or later. Under Bun, tsrs's launcher execs the
  tsrs binary with stdout still non-blocking, because Bun's stdout has no `_handle.setBlocking`.
  Older binaries exit once the lint output fills the pipe, and `vp check` reports "Linting could not
  start" instead of the findings. Later ones wait and retry the write.
- **Vitest 5.1.2 or later**, as in Vite+ 1.9.0 or later. Bun's `child.channel` has no `unref`,
  and Vitest 5.1.1 calls it, so `vp test run` fails with "child.channel?.unref is not a function"
  and runs no tests.

## A Bun project's release

A release installs `node_modules` in two steps, as a pnpm release does:

1. `fetchBunDeps` fetches every package that `bun.lock` names into a Bun cache. The cache is a
   fixed-output derivation, so the fetch may use the network and Nix checks its hash.
2. `bunConfigHook` installs `node_modules` from that cache, without the network, after the
   configure phase.

Both come from files in the SDK, because the toolchain holds only packages for `PATH`:

```nix
fetchBunDeps = pkgs.callPackage "${sdk}/lib/fetch-bun-deps.nix" { };
bunConfigHook = pkgs.callPackage "${sdk}/lib/bun-config-hook.nix" { };
```

`sdk` is the projects-sdk source: the flake's input or devenv's `inputs.projectSdk`. Both files take
`bun` from `pkgs`, the same Bun as the toolchain's.

### fetchBunDeps

`fetchBunDeps { pname, version, src, hash }` returns the cache.

- `src` holds the project's `package.json` and `bun.lock`, and the `package.json` of every
  workspace. The release's own `src` will do.
- `hash` is the cache's hash. Set it to `""`, build, and copy the hash that Nix reports. A change to
  `bun.lock` changes the hash.
- `os` and `cpu` name the platform whose optional dependencies the cache holds, such as the
  `@tsrs/linux-x64` build of tsrs. They default to the platform the release is built for, so each
  system has its own hash. With `os = "*"` and `cpu = "*"`, the cache holds every platform's builds,
  for glibc and musl alike, and Linux and Darwin share one hash. This holds since v0.8.0. Before,
  a fetch on Linux left out musl builds and a fetch on Darwin kept them.
- `libc` names the libc of those builds. It defaults to `"glibc"`, Nix's libc, when `os` is
  `"linux"`, and to `"*"` otherwise. A release for a musl system passes `libc = "musl"`. Bun reads
  the flag since 1.4.4.
- `os`, `cpu` and `libc` each take a list too, such as `os = [ "linux" "darwin" ]`, and the cache
  then holds the builds that match any of its values. A release built for a few systems can list
  them and share one hash without every platform's builds. An optional package that names no
  `libc`, as macOS builds do, matches any `libc`, so `libc = "glibc"` keeps them.

The shared hash covers registry packages, and holds only while these stay the same:

- **Bun's version.** Bun names its cache directories by version, so a nixpkgs update that moves Bun
  changes the hash. The fetch and the hook both take `bun` from `pkgs`, so they always agree.
- **The downloads.** Bun exits successfully when an optional package fails to download, and the
  cache then lacks it. A hash mismatch after a registry hiccup goes away on a retry.
- **Git dependencies.** For a `git` dependency Bun caches a bare clone of the whole repository, so a
  new branch upstream changes the hash even though the locked commit doesn't move.

The fetch runs `bun install --frozen-lockfile --ignore-scripts`, so no package's install script
runs. Bun indexes its cache with symlinks that hold the cache's absolute path. The fetch deletes
them, because they would make the hash depend on the path, and an install finds the packages without
them. It also deletes the empty `.tmp` directory that Bun leaves in the cache when its temporary
directory is on another mount, so the builder's mounts don't change the hash either.

### bunConfigHook

`bunConfigHook` copies `bunDeps`, the cache, to a writable directory, because Bun writes the
packages it patches (`patchedDependencies`) into its cache. It runs
`bun install --frozen-lockfile --offline --ignore-scripts --backend=copyfile` with the flags in
`bunInstallFlags`, such as `[ "--production" ]` to leave out `devDependencies`. It then points the
`#!/usr/bin/env node` lines in `node_modules` at the `node` on `PATH`. The hook brings only Bun, so a
release that runs package bins in its build puts the toolchain's `nodejs` or `node` in
`nativeBuildInputs`. Without one the lines stay as they are, and the sandbox has no
`/usr/bin/env`. The hook runs after the configure phase, so a release that sets `dontConfigure`
gets no `node_modules`.

The hook exports `BUN_INSTALL_CACHE_DIR`, so a later `bun install --offline` in the build reads the
same cache. A second install doesn't remove packages that the first one installed. To build with
`devDependencies` and ship without them, delete `node_modules` before the second install:

```sh
rm -rf node_modules
bun install --frozen-lockfile --offline --ignore-scripts --backend=copyfile --production
```

### Prebuilt binaries

npm's prebuilt Linux binaries, such as those of tsrs, Vite+ and oxlint, load glibc and libgcc from
paths that the build sandbox lacks. A release that runs them in its build puts `autoPatchelfHook` in
`nativeBuildInputs` and `stdenv.cc.cc.lib` in `buildInputs`, sets `dontAutoPatchelf = true`, and
runs `autoPatchelf` on the packages it runs before it runs them.

### Example

A CLI that Bun runs from its TypeScript sources, with its runtime dependencies only:

```nix
{
  lib,
  stdenvNoCC,
  callPackage,
  makeWrapper,
  toolchain,
  sdk,
}:
let
  fetchBunDeps = callPackage "${sdk}/lib/fetch-bun-deps.nix" { };
  bunConfigHook = callPackage "${sdk}/lib/bun-config-hook.nix" { };
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "ug-export";
  version = "0.2.0";
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../bun.lock
      ../tsconfig.json
      ../src
    ];
  };

  bunDeps = fetchBunDeps {
    inherit (finalAttrs) pname version src;
    hash = "sha256-VFyV+y7H3cBm5iPYGSAzEyhMJvtaZs0xHC6eD0k4WWc=";
  };
  bunInstallFlags = [ "--production" ];

  nativeBuildInputs = [
    bunConfigHook
    makeWrapper
  ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/ug-export $out/bin
    cp -a package.json tsconfig.json node_modules src $out/lib/ug-export/
    makeWrapper ${lib.getExe toolchain.bun} $out/bin/ug-export \
      --add-flags "--config=/dev/null --no-env-file $out/lib/ug-export/src/main.ts"
    runHook postInstall
  '';
})
```

The release ships `tsconfig.json`, because Bun reads the `#/` import mapping from its `paths`. The
wrapper passes `--config=/dev/null --no-env-file`, because Bun otherwise reads the `bunfig.toml` and
`.env` of the directory the program runs in, including another project's preloads.

## pnpm projects

pnpm installs the dependencies, and Node runs the code. The pnpm is the one that `packageManager`
names, such as `pnpm@12.26.0`. Its `nodejs-slim` is the toolchain's Node, which `fetchPnpmDeps`
runs.

### Where pnpm comes from

pnpm 12 is a native binary, published to npm once per platform: `@pnpm/exe.linux-x64`,
`@pnpm/exe.linux-arm64`, `@pnpm/exe.darwin-arm64` and so on. When `packageManager` names a pnpm,
pnpm records that version in the first YAML document of `pnpm-lock.yaml`, with every platform's
integrity:

```text
---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: 12.26.0
        version: 12.26.0

packages:

  '@pnpm/exe.linux-x64@12.26.0':
    resolution: {integrity: sha512-MZiMSTkC8buH3EGfkDootc2WvE/5tUzXhrM6hVcCgDWS7WbU7AefjLAp7hEjBw74E88JXglp7d+A0BSbRt91yA==}
```

The toolchain reads the integrity of the current system's package from there and fetches the
tarball from registry.npmjs.org with it. On Linux, autoPatchelf points the binary at Nix's glibc.
pnpm tells glibc from musl by that loader, so it installs the `-gnu` builds of native packages.

`packageManager` names the version, and the lockfile holds the hash. Renovate moves both in its
`dependencies` pull request (fleet's `docs/renovate.md`). A pnpm update changes a `fetchPnpmDeps`
hash, as any lockfile change does.

### packageManager

When `packageManager` names another pnpm than the one running, pnpm 12 downloads the named version
and runs that instead, without a word. Make pnpm refuse instead, in `pnpm-workspace.yaml`:

```yaml
pmOnFail: error
```

The dev shell runs the named pnpm, so pnpm refuses with `ERR_PNPM_BAD_PM_VERSION` only in a shell
loaded before the field changed. Reload the shell. Nix builds don't check: `fetchPnpmDeps` and
`pnpmConfigHook` export `pnpm_config_pm_on_fail=ignore`, which wins over the file, and they run the
toolchain's pnpm anyway.

To move to another pnpm by hand, set the field, then let the new pnpm record itself in the
lockfile:

```sh
pnpm pkg set packageManager=pnpm@12.27.0
pnpm --pm-on-fail=download install --lockfile-only
```

`--pm-on-fail=download` makes the running pnpm switch to the named one for that command. When the
lockfile doesn't record the named pnpm, the toolchain fails to evaluate and says so. Run the second
command with any pnpm 12, such as `nix shell nixpkgs#pnpm_12`, then reload the shell.

## In a repository

devenv and the flake share `nix/toolchain.nix`, which adds the repository's own tools to the SDK's:

```nix
# `sdk` is the projects-sdk source: the flake's input or devenv's `inputs.projectSdk`.
{ pkgs, sdk }:
import "${sdk}/lib/toolchain.nix" {
  inherit pkgs;
  root = ../.;
}
// {
  postgresql = pkgs.postgresql_18;
}
```

A Bun project that needs the real Node adds `realNode = true;` to the call.

The flake passes its input:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    projects-sdk = {
      url = "github:<owner>/projects-sdk/v0.7.0";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    { nixpkgs, projects-sdk, ... }:
    let
      toolchain = pkgs: import ./nix/toolchain.nix { inherit pkgs; sdk = projects-sdk; };
    in
    {
      devShells.x86_64-linux.ci = nixpkgs.legacyPackages.x86_64-linux.mkShellNoCC {
        packages = builtins.attrValues (toolchain nixpkgs.legacyPackages.x86_64-linux);
      };
    };
}
```

devenv passes `projectSdk`, the same SDK pinned in `devenv.yaml` with `flake: false`:

```nix
{ pkgs, inputs, ... }:
{
  packages = builtins.attrValues (import ./nix/toolchain.nix { inherit pkgs; sdk = inputs.projectSdk; });
}
```

A repository without extra tools calls `projects-sdk.lib.toolchain { inherit pkgs; root = ./.; }`
in the flake and `import (inputs.projectSdk + "/lib/toolchain.nix") { inherit pkgs; root = ./.; }`
in devenv.

Pin `devenv.yaml` to the flake's SDK release and nixpkgs revision.
