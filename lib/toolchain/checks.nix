# lib.toolchain picks its tools by the project's lockfile, and a Bun project installs node_modules
# offline from fetchBunDeps. `pnpm-project` has a pnpm 12 lockfile that records only pnpm itself.
# `bun-project` depends on semver, whose bin starts with `#!/usr/bin/env node`, and patches that bin
# as Studienbuch patches its dependencies. Its optional dependency is a musl-only build, which the
# fetch with `os = "*"` and `cpu = "*"` must hold, so that Linux and Darwin agree on the hash, and a
# fetch that lists its platforms must hold too.
{ pkgs, ... }:
let
  toolchain = args: import ../toolchain.nix ({ inherit pkgs; } // args);
  names = args: toString (builtins.attrNames (toolchain args));
  root = ./bun-project;
  pnpmProjectTools = toolchain { root = ./pnpm-project; };
  bunProjectTools = toolchain {
    inherit root;
    realNode = false;
  };
  fetchBunDeps = pkgs.callPackage ../fetch-bun-deps.nix { };
  bunConfigHook = pkgs.callPackage ../bun-config-hook.nix { };
in
{
  toolchain = pkgs.stdenvNoCC.mkDerivation {
    name = "toolchain";
    src = root;
    pnpmProject = names { root = ./pnpm-project; };
    bunProject = names { inherit root; };
    bunProjectWithBunAsNode = names {
      inherit root;
      realNode = false;
    };
    bunDeps = fetchBunDeps {
      pname = "toolchain-fixture";
      version = "0";
      src = root;
      os = "*";
      cpu = "*";
      hash = "sha256-O2lct4H6RzmWCRKs9xRr+Xb4RWnhbQcGuvM4DFQum+s=";
    };
    # Each list matches the musl build by a different element, so Bun must read every flag to keep it.
    bunDepsListed = fetchBunDeps {
      pname = "toolchain-fixture-listed";
      version = "0";
      src = root;
      os = [
        "linux"
        "darwin"
      ];
      cpu = [
        "arm64"
        "x64"
      ];
      libc = [
        "musl"
        "glibc"
      ];
      hash = "sha256-O2lct4H6RzmWCRKs9xRr+Xb4RWnhbQcGuvM4DFQum+s=";
    };
    nativeBuildInputs = builtins.attrValues bunProjectTools ++ [
      bunConfigHook
      pnpmProjectTools.pnpm
    ];
    buildPhase = ''
      [ "$pnpmProject" = "nodejs pnpm" ]
      [ "$(pnpm --version)" = 12.29.0 ]
      [ "$bunProject" = "bun nodejs" ]
      [ "$bunProjectWithBunAsNode" = "bun node" ]
      [ "$(node -e 'console.log(typeof Bun)')" = object ]
      [ "$(node_modules/.bin/semver 1.2.3)" = 1.2.3 ]
      [ "$(head -1 node_modules/semver/bin/semver.js)" = "#!$(command -v node)" ]
      grep -q 'patched by the toolchain check' node_modules/semver/bin/semver.js
      ls -d "$bunDepsListed"/@napi-rs/nice-linux-x64-musl@1.1.1*
    '';
    installPhase = "touch $out";
  };
}
