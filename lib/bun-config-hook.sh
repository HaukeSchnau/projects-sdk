# shellcheck shell=bash

bunConfigHook() {
    echo "Executing bunConfigHook"

    if [ -z "${bunDeps-}" ]; then
        echo "Error: bunConfigHook installs from 'bunDeps', the output of fetchBunDeps, which is unset." >&2
        exit 1
    fi

    # Bun writes the packages it patches into its cache, so it gets a writable copy of the store's.
    # A later `bun install --offline` in the build, such as a production install, reads it too.
    export BUN_INSTALL_CACHE_DIR=$TMPDIR/bun-cache
    cp -R --preserve=mode "$bunDeps" "$BUN_INSTALL_CACHE_DIR"
    chmod -R u+w "$BUN_INSTALL_CACHE_DIR"

    local -a flagsArray
    concatTo flagsArray bunInstallFlags

    # Hard links would share the store's read-only files with node_modules.
    if ! bun install --frozen-lockfile --offline --ignore-scripts --no-progress --backend=copyfile \
        "${flagsArray[@]}"; then
        echo "Error: bun install failed. If bunDeps lacks packages that bun.lock names, set its hash to \"\" and build to get the new one." >&2
        exit 1
    fi

    patchShebangs node_modules

    echo "Finished bunConfigHook"
}

postConfigureHooks+=(bunConfigHook)
