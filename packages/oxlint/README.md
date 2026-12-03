# @schnau/oxlint

The lint config our TypeScript repositories share, for oxlint under Vite+. It holds the baseline
every repository had copied into its `vite.config.ts`, one vendored copy of
[anti-slop](https://github.com/dmmulroy/anti-slop), and a plugin of our own, `schnau`, with rules
for our TypeScript conventions. A repository extends the parts that fit its code and adds only its
own rules.

## Use

```sh
pnpm add -D @schnau/oxlint
```

```ts
// vite.config.ts
import { Preset } from "@schnau/oxlint";
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    extends: [
      Preset.base({ ownPackages: ["@stu/"] }),
      Preset.effect(),
      Preset.react({ files: ["apps/app/**", "apps/web/**", "packages/ui/**"], atoms: true }),
      Preset.expo({ files: ["apps/app/**", "packages/ui/**"] }),
    ],
    // `extends` doesn't carry `ignorePatterns`.
    ignorePatterns: [...Preset.ignorePatterns, "deploy"],
    rules: {
      "import/no-cycle": "error",

      // A service key is the string Effect looks a service up by, and renaming the keys we have
      // is churn without a bug behind it.
      "effecttsgo/deterministic-keys": "off",
    },
  },
});
```

The package needs Vite+ 1.8 (oxlint 1.94). The Effect part also needs `@effect/tsgo` 0.73.4 or 0.74,
with `"prepare": "effect-tsgo patch --oxlint --tsrs --no-typescript"` in `package.json` so oxlint
knows the `effecttsgo` rules, and the tsconfig extends `@schnau/tsconfig/effect` (0.1.2 or later)
for `effecttsgo/prefer-namespace-import`.

pnpm installs a version only a day after its release. Our own package can skip the wait:

```yaml
# pnpm-workspace.yaml
minimumReleaseAgeExclude:
  - "@schnau/oxlint"
  - "@schnau/tsconfig"
```

A Bun repository adds it with `bun add -d @schnau/oxlint` and needs no exclusion, because Bun has no
release-age gate.

### Setting up a repository

- Expo code's `#/` imports name the file's extension when package.json `imports` resolves them,
  because Metro resolves a subpath import only to the exact file. Where a platform twin such as
  `Menu.android.tsx` must resolve, the imports stay extensionless and tsconfig `paths` mirror
  package.json `imports` (`"#/*": ["./src/*"]`), because Expo's tsconfig paths resolver tries the
  platform extensions.
- With `@effect/vitest`, the root's `vite` devDependency is an alias of Vite+'s core
  (`"vite": "npm:@voidzero-dev/vite-plus-core@<the version vite-plus depends on>"`). Otherwise
  @effect/vitest resolves a second Vitest, and `it.effect` doesn't find its suite.
- A disable comment the preset reports as unused may still hide other rules. The React Compiler
  rules (`react/set-state-in-effect`, `react/exhaustive-effect-dependencies`) skip a component that
  disables a `react-hooks/` rule, so deleting `// eslint-disable-next-line react-hooks/exhaustive-deps`
  can surface their findings.

### What `extends` carries

A config in `extends` merges into the repository's own. Later entries win over earlier ones, and the
repository's `rules`, `categories` and `overrides` win over theirs. Overrides apply after top-level
rules, though, so a rule that a part turns on only for some files goes off only in an override of
the repository's own:

```ts
overrides: [
  {
    // Our snapshot tests compare rendered timestamps.
    files: ["**/*.test.ts"],
    rules: { "schnau/no-wall-clock-in-tests": "off" },
  },
],
```

Those are the test rules, `require-off-reason`, the React and Expo parts' rules, and
`unicorn/filename-case` in `internal/`. Every other rule goes off in the repository's `rules`.

| Key                                          | Through `extends`                                            |
| -------------------------------------------- | ------------------------------------------------------------ |
| `rules`, `categories`, `overrides`           | yes                                                          |
| `plugins`, `jsPlugins`                       | yes, joined with the repository's                            |
| `options` (`typeAware`, `denyWarnings`, ...) | yes, unless the repository sets the same option              |
| `ignorePatterns`                             | no: spread `Preset.ignorePatterns` into the repository's own |
| `settings`, `env`, `globals`                 | no: the repository sets them. No part needs them.            |

oxlint rejects a relative plugin path in an extended config, so the parts name each plugin by its
absolute path inside this package.

### Turning a rule off

Every rule a repository turns off carries its reason in a comment above it.
`schnau/require-off-reason` checks that in `vite.config.ts`. An override may give one reason for all
of its rules, in a comment above it or above its first property.

## The parts

### `Preset.base(options?)`

For every repository.

- `plugins` (eslint, import, node, oxc, typescript, unicorn), the `correctness`, `suspicious` and
  `perf` categories at `error`, and
  `options: { typeAware: true, typeCheck: true, denyWarnings: true, reportUnusedDisableDirectives: "error" }`.
- `vite-plus/prefer-vite-plus-imports` from Vite+'s own plugin, `vite-plus/oxlint-plugin`, which
  oxlint resolves from the repository's vite-plus.
- The baseline: `typescript/no-explicit-any`, `typescript/no-non-null-assertion`,
  `typescript/consistent-type-imports`, `eslint/eqeqeq`, `unicorn/prefer-node-protocol`.
- Conventions oxlint checks on its own:
  - `typescript/consistent-type-definitions` (`interface` for object shapes),
    `typescript/no-unsafe-type-assertion`, `typescript/switch-exhaustiveness-check`.
  - `import/no-default-export`, except in configs (`*.config.*`), Alchemy stacks (`alchemy.run.ts`),
    Astro pages (`src/pages/**`) and the files in `defaultExports`.
  - `import/no-relative-parent-imports`: cross-folder imports use subpath imports (`#/ui/Button.tsx`).
  - `unicorn/filename-case`, see [File names](#file-names).
  - `node/no-process-env`, except in configs, Alchemy stacks, `config.ts`, `Config.ts`, `env.ts`,
    `Env.ts` and the files in `configModules`.
  - `import/no-unassigned-import`, which lets stylesheets (`**/*.css`) and fonts (`@fontsource/**`,
    `@fontsource-variable/**`) through.
  - `eslint/no-restricted-imports` for `vitest` (use `vite-plus/test`; `@effect/vitest` stays
    allowed) and for the libraries our stack replaces: zod, yup, io-ts, axios, jest, ts-node, tsx and
    prisma. Each message names the replacement. `allowImports` keeps some of them, and a repository
    that restricts more spreads `Preset.restrictedImports` into its own rule.
- anti-slop: every rule but `require-safety-comment-for-type-assertion`.
- `schnau`: `module-shape`, `no-cast-wrapper`, `no-file-kind-directories`,
  `no-json-stringify-equality`, `no-low-value-comments`, `no-throwing-errors`,
  `require-suppression-reason`, `no-em-dash-copy` outside tests, the test rules in tests, and
  `require-off-reason` in `vite.config.ts`.
- Off, with the reason beside each in `src/Preset.ts`: `import/no-self-import`, `eslint/no-shadow`,
  `eslint/no-await-in-loop`, `typescript/consistent-return`, `oxc/no-map-spread`,
  `unicorn/consistent-function-scoping`.

| Option           | Default                             | Meaning                                                                          |
| ---------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| `ownPackages`    | `[]`                                | Prefixes of the workspace's packages, which `module-shape` checks                |
| `allowImports`   | `[]`                                | Restricted libraries the repository keeps, such as `["zod"]`                     |
| `tests`          | `["**/*.{test,spec}.{ts,tsx,mts}"]` | Where the test rules run, and where `no-throwing-errors` lets `node:assert` pass |
| `defaultExports` | `[]`                                | More files a framework reads a default export from                               |
| `configModules`  | `[]`                                | More files that may read `process.env`                                           |

`allowImports` names a library as the restriction does, and keeps its subpaths and its scope too:
`"zod"` keeps `zod/v4`, and `"prisma"` keeps `@prisma/client`. Every other restriction stays.

### `Preset.effect(options?)`

For Effect code in `files`. Every rule of @effect/tsgo's `correctness`, `antipattern` and `style`
presets at `error`, read from the repository's own `@effect/tsgo` so the names match the patched
oxlint. anti-slop's Effect rules `no-manual-effect-error-tag`, `no-manual-tagged-construction` and
`no-service-constructor-imports`. Our `effect-fn-name`, `no-inline-schema-compile`,
`prefer-catch-tags`, `tagged-error-name`, `prefer-effect-fn` and `constant-log-message` outside
tests, and `no-manual-effect-runtime-in-tests` in tests. Off, with reasons:
`effecttsgo/unstable-api-usage`, `effecttsgo/strict-effect-provide`,
`effecttsgo/effect-try-without-catch`, `effecttsgo/missing-pipeable-signature`,
`effecttsgo/yield-in-call-argument`, `anti-slop-effect/no-manual-tag-comparison`,
`anti-slop-effect/prefer-effect-match`, `eslint/no-underscore-dangle`. A repository whose tsconfig
lists `allowedUnstableApis` turns `effecttsgo/unstable-api-usage` back on in its `rules`, so any
other unstable module still fails.

| Option  | Default                             | Meaning                                                  |
| ------- | ----------------------------------- | -------------------------------------------------------- |
| `files` | `["**/*.{ts,tsx,mts,cts}"]`         | Where Effect code lives; JavaScript configs stay outside |
| `tests` | `["**/*.{test,spec}.{ts,tsx,mts}"]` | Where the test rules run                                 |

The rules stay at the top level, and an override turns all of them off outside `files`. So a
repository turns one off in its own `rules`, as before, but can't turn one on outside `files`
there. A repository whose lint plugins, scripts or other code aren't Effect code names its Effect
code: `Preset.effect({ files: ["apps/*/src/**", "packages/*/src/**"] })`. Otherwise
`effecttsgo/strict-boolean-expressions` and the rest report plain TypeScript too.

#### Which Effect presets

@effect/tsgo 0.74.1 ships seven presets. `correctness` (26 rules), `antipattern` (21) and `style`
(78) are its rule groups. `effectNative` (28) asks for Effect's APIs over globals such as `Date`,
`fetch`, `console`, `JSON` and `process.env`. `recommended` and `strict` hold the 100 rules that are
on by default, at their default severity or all at `error`. `maintainers` is for Effect's own code.

The part takes `correctness`, `antipattern` and `style`, which our conventions name:

- oxlint's `correctness` and `suspicious` categories already turn on all 47 rules of `correctness`
  and `antipattern`, so `strict` and the three groups differ only in style rules and in
  `abort-controller-in-effect`. `style` adds 22 rules that are off by default, among them
  `prefer-namespace-import`, which our import convention needs, and, since 0.74,
  `sql-tagged-row-type-to-sql-schema`, which asks for `SqlSchema` where `` sql<Row>`…` `` only
  asserts the row type.
- `effectNative`'s rules for code outside Effect (`global-date`, `global-console`, `global-json`)
  fit only directories that are Effect throughout, so they need globs per repository, and its
  native-method rules (`prefer-effect-array`, `prefer-effect-string`, `prefer-effect-record`)
  rewrite correct native code without catching a bug. A repository adds the group for its Effect-only
  code itself:

```ts
import { effectNative } from "@effect/tsgo/oxlint-presets";

const errors = (rules: ReadonlyArray<string>) =>
  Object.fromEntries(rules.map((rule) => [rule, "error"] as const));

// in `lint`
overrides: [{ files: ["apps/server/**"], rules: errors(Object.keys(effectNative.rules ?? {})) }],
```

### `Preset.react({ files, tests?, atoms? })`

For React code in `files`. The `react` and `jsx-a11y` plugins, `react/rules-of-hooks` and our
`no-hookless-use-function` in `files`, `require-disposable-render` in component tests. Off, with
reasons: `react/exhaustive-deps`, `react/no-unstable-nested-components`,
`react/jsx-no-constructed-context-values`, `react/no-object-type-as-default-prop`,
`react/react-in-jsx-scope`, `jsx-a11y/no-autofocus`. Outside `files`, a function named `use`, such
as `HttpRouter.use`, is no hook.

| Option  | Default                    | Meaning                                                 |
| ------- | -------------------------- | ------------------------------------------------------- |
| `files` | required                   | Where React code lives                                  |
| `tests` | `["**/*.{test,spec}.tsx"]` | Component tests, where `require-disposable-render` runs |
| `atoms` | `false`                    | Runs `no-ad-hoc-state-or-effects` in `files`            |

`atoms` is for code that keeps its state in Effect Atom and builds with the React Compiler.
`no-ad-hoc-state-or-effects` sends state to atoms and memoization to the compiler, so without them
it reports every `useState`, `useEffect` and `useMemo`.

### `Preset.expo({ files, routes? })`

For the code in `files` that runs on devices, next to the React part and after the base part. Our
`no-hermes-unsupported-apis` and `platform-twin-extension`. `routes` (`**/src/app/**` and `app/**`
by default) may default-export their screen. `import/no-unassigned-import` also lets
`react-native-gesture-handler` and `expo-router/entry` through, in every file. Off in `files`, with
reasons: `unicorn/no-array-sort` and `unicorn/no-array-reverse`, which push toward `toSorted` and
`toReversed` that Hermes lacks, `react/style-prop-object`, `react/capitalized-calls`, which takes
React Native libraries' factories such as `Gesture.Pan()` and `Skia.XYWHRect()` for components
called as functions, `jsx-a11y/aria-role`, which reads @expo/ui's `role="destructive"` as an ARIA
role, and `jsx-a11y/prefer-tag-over-role`, which asks for HTML elements React Native doesn't have.

## File names

`unicorn/filename-case` checks what a name alone shows:

- File names are PascalCase (modules, components) or kebab-case (scripts, entry points, configs).
- `use…` hooks may be camelCase.
- Files in `internal/` are camelCase.
- Framework names that start with `[`, `+`, `$` or `(` pass, and so does `_layout.tsx`, because the
  rule ignores leading underscores.

It can't tell whether a file is a module, so `zone.ts` passes where the convention wants `Zone.ts`,
and a component named `task-card.tsx` passes too. `schnau/module-shape` checks the PascalCase `.ts`
files it finds.

`module-shape` takes `X.ts` and its platform twins (`X.web.ts`, `X.native.ts`, `X.ios.ts`,
`X.android.ts`) for module `X`, so each twin ends with its own `export * as X from "./X.web.ts"`. An
import without an extension, such as `./Tree` or `#/core/Tree`, names module `Tree` when `Tree.ts`
or a twin of it exists; `#/` imports resolve through the nearest package.json's `imports`. Imports
of other files, such as `./shader.wgsl` or `./styles.css`, aren't our modules.

## The `schnau` rules

| Rule                                 | Part        | What it rejects                                                                                     |
| ------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------- |
| `module-shape`                       | base        | `X.ts` or its twin without `export * as X`; namespace or member imports of our modules              |
| `no-cast-wrapper`                    | base        | A function whose whole body returns one of its parameters `as T`                                    |
| `no-file-kind-directories`           | base        | Directories named `lib`, `utils`, `helpers`, `common`, `shared`, `misc`, `types`                    |
| `no-json-stringify-equality`         | base        | Comparing two values through `JSON.stringify`                                                       |
| `no-low-value-comments`              | base        | Comments that repeat the code, divide sections, narrate tests, or run past four lines (links aside) |
| `no-throwing-errors`                 | base        | `throw`, `Promise.reject`, assertion modules (but `node:assert` in tests) and `asserts` signatures  |
| `require-suppression-reason`         | base        | A lint, `@ts-` or Effect suppression without a reason                                               |
| `no-em-dash-copy`                    | base        | Em dashes in strings and JSX text, outside tests                                                    |
| `require-off-reason`                 | base        | A rule turned off in `vite.config.ts` without a comment above it                                    |
| `no-wall-clock-in-tests`             | base, tests | `Date.now()`, `new Date()`, `performance.now()` in tests                                            |
| `no-real-time-wait-in-tests`         | base, tests | Real-clock waits where a test should await an event or drive the TestClock                          |
| `no-polling-loop-in-tests`           | base, tests | Loops that spin on `yieldNow`, sleeps or ticks until a predicate holds                              |
| `no-test-in-loop`                    | base, tests | Tests declared in a `for` loop instead of `.each`                                                   |
| `no-test-timeout-or-unreasoned-skip` | base, tests | Per-test timeouts and retries; skips without `// quarantine: <why>`                                 |
| `no-dom-test-environment`            | base, tests | `@vitest-environment` comments other than `node`, and jsdom or happy-dom imports                    |
| `effect-fn-name`                     | effect      | `Effect.fn` without a `"Service.operation"` span name                                               |
| `prefer-effect-fn`                   | effect      | A reusable function that only returns `Effect.gen(...)`                                             |
| `prefer-catch-tags`                  | effect      | `Effect.catchTag` where `Effect.catchTags` works                                                    |
| `tagged-error-name`                  | effect      | Tagged errors named `...Error` or tagged other than `Domain.ClassName`                              |
| `constant-log-message`               | effect      | Values turned into text in log messages and annotations                                             |
| `no-inline-schema-compile`           | effect      | `Schema.decode...`/`encode...` of a hoistable schema compiled inside a function body                |
| `no-manual-effect-runtime-in-tests`  | effect      | `Effect.runPromise` and friends in tests, where `it.effect` belongs                                 |
| `no-ad-hoc-state-or-effects`         | react       | React's state, effect and memo hooks outside documented custom hooks, with `atoms`                  |
| `no-hookless-use-function`           | react       | A `use…` function that calls no hook                                                                |
| `require-disposable-render`          | react       | Hand-made React roots, `act` and lifecycle hooks in component tests                                 |
| `no-hermes-unsupported-apis`         | expo        | `toSorted`, `toReversed`, `toSpliced` and `Intl.Segmenter`, which Hermes lacks                      |
| `platform-twin-extension`            | expo        | A platform file that a twin with another extension shadows in Metro                                 |

Many of them come from T3 Code's lint plugin (MIT, `T3CODE-LICENSE`).

## Changes in 0.1.2

- The base part allows stylesheets and fonts in `import/no-unassigned-import`, and the Expo part
  `react-native-gesture-handler` and `expo-router/entry`.
- The base part turns on `vite-plus/prefer-vite-plus-imports` through Vite+'s plugin.
- `Preset.base({ allowImports: ["zod"] })` lifts the restriction on the libraries it names and
  keeps the rest.
- `module-shape` takes platform twins (`X.web.ts`) for module `X`, checks imports of a module
  without its extension, leaves imports of assets such as `.wgsl` alone, and says so when the module
  exports a class under its own name, which the self-export would clash with.
- `no-low-value-comments` doesn't count a line that is only a link toward the four lines.
- `no-throwing-errors` lets `node:assert` through in tests, and its messages ask for an explicit
  failure value first and Effect's error channel in Effect code.
- `no-dom-test-environment` passes `// @vitest-environment node`.
- Off in the Expo part, with reasons: `jsx-a11y/aria-role` and `jsx-a11y/prefer-tag-over-role`.

To upgrade, delete the repository's own `import/no-unassigned-import` allow lists, its `vite-plus`
jsPlugin and rule, its filtered `no-restricted-imports` (pass `allowImports` instead), and its offs
for the rules above. Some code gets new findings:

- `module-shape` reports member imports of modules written without an extension, such as
  `export { pathLabel } from "./Tree"`.
- `vite-plus/prefer-vite-plus-imports` asks a local lint plugin that doesn't depend on
  `@oxlint/plugins` to import `vite-plus/lint/plugins` instead, which `vp lint --fix` does. Code
  that builds with Vite itself rather than Vite+ turns the rule off.

## Changes in 0.1.1

- No part sets `import/extensions` any more: the base asked relative imports for `.ts` or `.tsx`,
  and the Expo part asked for none.
- `no-ad-hoc-state-or-effects` runs only with `Preset.react({ atoms: true })`.
- `Preset.react`'s `tests` default to component tests (`.test.tsx`), so `require-disposable-render`
  leaves server tests alone.
- `Preset.effect` takes `files`, TypeScript source by default, and no longer lints JavaScript
  configs.
- Off, with reasons: `react/capitalized-calls` in the Expo part, `effecttsgo/yield-in-call-argument`
  in the Effect part.
- `no-inline-schema-compile` passes a schema that reads a value bound inside the function: a
  parameter, a loop's entry or a call's result.
- `@effect/tsgo` 0.74 works too. 0.74.1 no longer pipes React hooks in
  `missed-pipeable-opportunity`, and 0.74 adds `sql-tagged-row-type-to-sql-schema` to `style`.

To upgrade, pass `atoms: true` where the React code should keep `no-ad-hoc-state-or-effects`, and
delete the repository's own offs for the rules above.

## Develop

- Each rule is one file in `src/rules/`, listed in `src/plugin.ts`. `src/Preset.ts` turns it on.
- A rule's fixture in `fixtures/` marks each line the rule must report with
  `// oxlint-disable-next-line schnau/<rule> -- fixture: <case>`. The workspace's `vp check` lints
  the fixtures with `reportUnusedDisableDirectives`, so a rule that stops reporting a marked line
  fails the check, and so does a report on an unmarked line. Fixtures import packages nobody
  installs, typed as `any` by `fixtures/modules.d.ts`.
- `src/anti-slop/` is anti-slop as upstream wrote it. Its `README.md` explains how to update it.
  `tsconfig.anti-slop.json` builds it with upstream's compiler settings.

A checkout runs the TypeScript in `src/`. Node refuses to strip types from files under
`node_modules`, and both Vite+ loading `vite.config.ts` and oxlint loading a plugin go through Node,
so the package on npm ships JavaScript and declarations built into `dist/`. `publishConfig` points
`exports` there, and `prepack` builds it.

## Publish

Raise `version` and merge it. Calder's `publish-oxlint` step then stages the release on npm, and a
maintainer approves it with 2FA (`npm stage approve <stage>`; the step's log names the stage).
