# `fetchBunDeps` fetches the packages a project's bun.lock names into a Bun cache, as a fixed-output
# derivation. `bunConfigHook` installs node_modules from it without the network. See
# docs/toolchain.md.
{
  lib,
  stdenvNoCC,
  bun,
  cacert,
}:
{
  pname,
  version,
  # The project's package.json and bun.lock, and every workspace's package.json.
  src,
  hash,
  # The platforms whose optional dependencies the cache holds, each a value or a list of them. `"*"`
  # takes every platform's. Values given, rather than these defaults, give every system the same hash.
  os ? stdenvNoCC.hostPlatform.node.platform,
  cpu ? stdenvNoCC.hostPlatform.node.arch,
  # The libc whose optional dependencies the cache holds: Nix's glibc for a Linux target, every libc
  # otherwise. It is always passed, because Bun's own default is glibc on Linux but every libc on
  # Darwin. A musl target passes `"musl"`.
  libc ? if lib.toList os == [ "linux" ] then "glibc" else "*",
}:
let
  # One flag per value: Bun takes a flag again for each platform it adds. With none, Bun would fall
  # back to the building system's platform, and the hash would differ between systems.
  flags =
    name: values:
    assert lib.assertMsg (
      lib.toList values != [ ]
    ) "fetchBunDeps: ${name} must name at least one value";
    lib.concatMapStringsSep " " (value: "--${name}=${lib.escapeShellArg value}") (lib.toList values);
in
stdenvNoCC.mkDerivation {
  pname = "${pname}-bun-deps";
  inherit version src;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    # A workspace whose packages are all local fetches nothing, and Bun creates no cache.
    mkdir -p $out
    BUN_INSTALL_CACHE_DIR=$out bun install --frozen-lockfile --ignore-scripts --no-progress \
      ${flags "os" os} ${flags "cpu" cpu} ${flags "libc" libc} \
      --backend=copyfile
    # Bun indexes its cache with absolute symlinks into it, which would tie the hash to the path. An
    # install finds the packages without them.
    find $out -type l -delete
    # Bun extracts into $out/.tmp only when its temp dir is on another mount than the cache, and
    # leaves it behind empty. Removing it keeps the builder's mounts out of the hash.
    rm -rf $out/.tmp
    runHook postBuild
  '';

  dontInstall = true;
  dontFixup = true;

  impureEnvVars = lib.fetchers.proxyImpureEnvVars;
  SSL_CERT_FILE = "${cacert}/etc/ssl/certs/ca-bundle.crt";

  outputHashMode = "recursive";
  outputHashAlgo = "sha256";
  outputHash = hash;
}
