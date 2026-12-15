# lib.toolchain picks its tools by the project's lockfile, and a Bun project installs node_modules
# offline from fetchBunDeps. `pnpm-project` has a pnpm 12 lockfile that records only pnpm itself.
# `bun-project` depends on semver, whose bin starts with `#!/usr/bin/env node`, and patches that bin
# as Studienbuch patches its dependencies.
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
      hash = "sha256-JF2QaOphVZzzxuZPurRkpqJTIfcR5DMnv0CnAHqkjXA=";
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
    '';
    installPhase = "touch $out";
  };
}
