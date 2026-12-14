# The tools every TypeScript project shares, picked by its lockfile. A pnpm project gets Node from the
# caller's nixpkgs and pnpm from npm at the version its `packageManager` names. A Bun project gets
# Bun from the caller's nixpkgs and Node, or a `node` that is Bun. See docs/toolchain.md.
{
  pkgs,
  # The directory with the project's package.json and its pnpm-lock.yaml or bun.lock.
  root,
  # A Bun project gets the real Node in place of the `node` that is Bun. It is the default until
  # tsrs runs under Bun: its launcher execs the tsrs binary with stdout still non-blocking there,
  # so `vp check` fails ("Linting could not start") once the lint output fills the pipe. Projects
  # whose own tools need Node, such as Expo CLI or Electron, pass `realNode = true`, so the default
  # can flip without them.
  realNode ? true,
}:
let
  inherit (pkgs) lib stdenv;
  nodejs = pkgs.nodejs-slim_26;

  isBun = builtins.pathExists (root + "/bun.lock") && !builtins.pathExists (root + "/pnpm-lock.yaml");
  inherit (pkgs) bun;
  # Bun started under the name `node` runs as Node does, so every `#!/usr/bin/env node` tool runs on
  # Bun.
  node = pkgs.runCommandLocal "node-bun-${bun.version}" { meta.mainProgram = "node"; } ''
    mkdir -p $out/bin
    ln -s ${lib.getExe bun} $out/bin/node
  '';

  packageManager = (lib.importJSON (root + "/package.json")).packageManager or "";
  # corepack's `+sha512.<hex>` suffix names its own download, not a pnpm release.
  pinned = builtins.match "pnpm@([0-9]+\\.[0-9]+\\.[0-9]+[^+]*)(\\+.*)?" packageManager;
  version =
    if pinned == null then
      throw "lib.toolchain: packageManager in ${toString root}/package.json is `${packageManager}`, not an exact pnpm version such as pnpm@12.26.0."
    else
      builtins.head pinned;

  # pnpm's native binary for this system, such as @pnpm/exe.linux-x64.
  exe = "exe.${stdenv.hostPlatform.node.platform}-${stdenv.hostPlatform.node.arch}";
  # pnpm 12 records the pnpm that packageManager names in the lockfile's first document, with the
  # integrity of each platform's binary. The project's own dependencies follow in the second.
  firstDocument = builtins.head (
    builtins.split "\n---\n" (builtins.readFile (root + "/pnpm-lock.yaml"))
  );
  locked = builtins.split "\n  '@pnpm/${lib.escapeRegex "${exe}@${version}"}':\n    resolution: \\{integrity: ([^}]+)}" firstDocument;
  integrity =
    if builtins.length locked == 3 then
      builtins.head (builtins.elemAt locked 1)
    else
      throw "lib.toolchain: ${toString root}/pnpm-lock.yaml doesn't record @pnpm/${exe}@${version}, which packageManager names. Any pnpm 12 writes it, switching to the named one: `pnpm --pm-on-fail=download install --lockfile-only`.";

  pnpm = stdenv.mkDerivation {
    pname = "pnpm";
    inherit version;
    src = pkgs.fetchurl {
      url = "https://registry.npmjs.org/@pnpm/${exe}/-/${exe}-${version}.tgz";
      hash = integrity;
    };
    nativeBuildInputs = [
      pkgs.makeWrapper
    ]
    ++ lib.optional stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
    # libgcc_s
    buildInputs = lib.optional stdenv.hostPlatform.isLinux stdenv.cc.cc.lib;
    # Stripping would invalidate the macOS binary's code signature, and macOS won't run it then.
    dontStrip = true;
    # The binary runs `pnpm dlx` when its own file is named pnpx or pnx, which a symlink isn't.
    installPhase = ''
      runHook preInstall
      install -Dm755 pnpm $out/bin/pnpm
      ln -s pnpm $out/bin/pn
      makeWrapper $out/bin/pnpm $out/bin/pnpx --add-flags dlx
      ln -s pnpx $out/bin/pnx
      runHook postInstall
    '';
    # fetchPnpmDeps runs Node from `pnpm.nodejs-slim`.
    passthru.nodejs-slim = nodejs;
    meta = {
      description = "Fast, disk space efficient package manager for JavaScript";
      homepage = "https://pnpm.io/";
      license = lib.licenses.mit;
      mainProgram = "pnpm";
      sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    };
  };
in
if !isBun then
  { inherit nodejs pnpm; }
else if realNode then
  { inherit bun nodejs; }
else
  { inherit bun node; }
