// From source: the package exports the JavaScript it publishes, which `prepack` builds.
import { Preset } from "./packages/oxlint/src/index.ts";
import { defineConfig } from "vite-plus";
import { defaultExclude } from "vite-plus/test/config";

// Each rule's fixture marks the lines it must report with `-- fixture:` directives.
const fixtures = "packages/oxlint/fixtures";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      // Vendored as upstream wrote it, so the next update is a plain copy.
      "packages/oxlint/src/anti-slop/**",
      // sops writes this file, and `sops edit` would undo any other indentation.
      "modules/nixos/services/test-secrets/secrets.yaml",
    ],
    sortPackageJson: {},
  },
  test: {
    // The fixtures include test files that exist to fail the lint, not to run.
    exclude: [...defaultExclude, `${fixtures}/**`],
    // @schnau/fleet has no tests yet, and the fixtures test the lint rules through `vp check`.
    passWithNoTests: true,
  },
  lint: {
    extends: [
      Preset.base({
        ownPackages: ["@schnau/"],
        // oxlint loads a plugin from its default export.
        defaultExports: ["packages/oxlint/src/plugin.ts"],
      }),
      Preset.effect(),
      Preset.react({ files: [`${fixtures}/react/**`], atoms: true }),
      Preset.expo({ files: [`${fixtures}/expo/**`], routes: [`${fixtures}/expo/app/**`] }),
    ],
    ignorePatterns: [
      ...Preset.ignorePatterns,
      // Vendored as upstream wrote it; upstream lints and tests it.
      "packages/oxlint/src/anti-slop",
    ],
    overrides: [
      {
        // @schnau/fleet predates the preset. Meeting these rules renames its exports and its errors'
        // tags, which its callers see, so that waits for a minor release of its own (52 findings).
        files: ["packages/fleet/**"],
        rules: {
          "effecttsgo/prefer-namespace-import": "off",
          "schnau/effect-fn-name": "off",
          "schnau/module-shape": "off",
          "schnau/no-low-value-comments": "off",
          "schnau/prefer-effect-fn": "off",
          "schnau/tagged-error-name": "off",

          // `Fleet.providers()` is the published API, and it builds fresh provider layers on each
          // call: a shared layer is memoized, so a second stack would get the first one's Stack and
          // Stage (3 findings).
          // https://github.com/Effect-TS/tsgo/blob/main/docs/rules/lazy-effect.md
          "effecttsgo/lazy-effect": "off",
        },
      },
      {
        files: [`${fixtures}/allow-imports.ts`],
        rules: {
          "eslint/no-restricted-imports": Preset.base({ allowImports: ["zod", "prisma"] }).rules?.[
            "eslint/no-restricted-imports"
          ],
        },
      },
      {
        // The preset says why it turns each rule off, as a repository's vite.config.ts does.
        files: ["packages/oxlint/src/Preset.ts", `${fixtures}/require-off-reason.ts`],
        rules: { "schnau/require-off-reason": "error" },
      },
    ],
  },
});
