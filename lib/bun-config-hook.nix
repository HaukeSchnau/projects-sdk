# `bunConfigHook` installs node_modules from `bunDeps`, the cache `fetchBunDeps` fetched, without the
# network. See docs/toolchain.md.
{
  makeSetupHook,
  bun,
  writableTmpDirAsHomeHook,
}:
makeSetupHook {
  name = "bun-config-hook";
  propagatedBuildInputs = [
    bun
    writableTmpDirAsHomeHook
  ];
} ./bun-config-hook.sh
