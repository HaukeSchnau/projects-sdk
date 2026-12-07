# The Node and pnpm every TypeScript project shares. Node comes from the caller's nixpkgs, pnpm from
# npm at the version the project's `packageManager` names. See docs/toolchain.md.
{
  pkgs,
  # The directory with the project's package.json and pnpm-lock.yaml.
  root,
}:
let
  inherit (pkgs) lib stdenv;
  nodejs = pkgs.nodejs-slim_26;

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
{
  inherit nodejs pnpm;
}
