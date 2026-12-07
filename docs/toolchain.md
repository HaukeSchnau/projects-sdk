# Toolchain

`lib.toolchain { pkgs, root }` returns the Node and pnpm every TypeScript project shares. `root` is
the directory with the project's `package.json` and `pnpm-lock.yaml`.

- `nodejs` is Node 26 (`nodejs-slim_26`, without npm and corepack). It comes from the `pkgs` a
  repository passes, so it moves with its nixpkgs. That nixpkgs, in the flake and in devenv, must
  have `nodejs-slim_26`; an older one fails evaluation on the missing attribute.
- `pnpm` is the pnpm that `packageManager` in `package.json` names, such as `pnpm@12.26.0`, fetched
  from npm. Its `nodejs-slim` is the same Node, which `fetchPnpmDeps` runs.

A new Node major lands here and reaches a repository when it moves its `projects-sdk` input to that
release and its nixpkgs to one that has it.

## Where pnpm comes from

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

The flake passes its input:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    projects-sdk = {
      url = "github:<owner>/projects-sdk/v0.5.0";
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

## packageManager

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
