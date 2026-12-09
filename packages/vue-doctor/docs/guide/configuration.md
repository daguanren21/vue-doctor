# Configuration and CI

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./configuration.zh-CN.md)

Set a rule's severity to change how a finding is reported. Set a CI threshold separately to decide whether the command should fail.

## Set rule severities and CI gates

Save `doctor.config.json` at the project root:

```json
{
  "scope": "src",
  "rules": {
    "component-prop-type-mismatch": "error",
    "vue-prefer-use-template-ref": "info"
  },
  "failOn": "error",
  "failOnIncompleteCoverage": true
}
```

Run `pnpm exec vue-doctor`. With this config, a prop type mismatch fails the run; a template-ref hint alone does not. Incomplete coverage fails even if there are no findings.

| Setting | What it changes |
| --- | --- |
| `rules[code]` | `error`, `warning` or `info` enables a registered rule at that severity; `off` disables it. Unknown codes are configuration errors, even when set to `off`. Find codes in the [rule catalog](./rules.md). |
| `failOn` / `--fail-on` | Fail on active findings at or above `info`, `warning` or `error`. Default: `never`. |
| `failOnIncompleteCoverage` / `--fail-on-incomplete-coverage` | Fail on `partial` or `blocked` coverage. Off by default. See [how to read coverage](./reports.md). |

Without either gate, a successful scan can exit `0` with findings or incomplete coverage. Configuration and operational errors still fail. To override the threshold for one run:

```bash
pnpm exec vue-doctor --fail-on warning --fail-on-incomplete-coverage
```

### Project configuration

`--config ./path/to/config.json` selects the Doctor config directly. Otherwise, the first match at the project root wins:

1. `doctor.config.*`, in extension order `.ts`, `.mts`, `.js`, `.mjs`, `.cjs`, `.json`.
2. `vue-doctor.config.*`, in the same order.
3. `package.json` field `vueDoctor`, or `vue-doctor` if `vueDoctor` is absent.

For code-based config, export `defineDoctorConfig(...)` from a trusted module. Config and its local imports load synchronously on each run: no top-level `await`. Put async analysis in a [rule pack's `run()`](./custom-rules.md). `pnpm exec vue-doctor --version` (or `-v`) prints the installed version without loading config.

## Run on pull requests

Add `@daguanren21/vue-doctor` as a dev dependency. Commit the project's `package.json` and lockfile so the runner installs the same CLI, then generate and commit the workflow:

```bash
pnpm exec vue-doctor ci install
```

`.github/workflows/vue-doctor.yml` uses the project's local executable, not a fresh CLI download. It checks files changed since the PR merge base, and scans all configured targets on pushes to `main` or `master`. By default it fails on errors **or** incomplete coverage. To replace an existing workflow with a warning threshold, run `pnpm exec vue-doctor ci install --fail-on warning --force`.

### Changed-file scans

```bash
pnpm exec vue-doctor --changed
pnpm exec vue-doctor --changed --changed-base origin/main...HEAD --scope src
```

Locally, `--changed` normally selects working-tree changes, including untracked files. Use a fetched base and `...HEAD` to compare committed changes from the merge base. Only files in the consuming project **and** effective scope are targets; `--scope` overrides config `scope`.

A valid empty selection still generates a fresh report for JSON output or Inspector. A missing or unreadable scope is not an empty selection: look in `coverage.source.discoveryIssues`.

## Project ESLint

If the project has an [`eslint.config.*` flat config](https://eslint.org/docs/latest/use/configure/configuration-files), Doctor uses its presets, plugins, parsers, processors, rule options, ignores and per-file overrides. Set `eslint.mode` to choose:

| Mode | When to use it |
| --- | --- |
| `auto` (default) | Use project ESLint when a config exists; otherwise use the opt-in built-in core rules. |
| `project` | Require the consuming project to provide ESLint 9+ and a config. |
| `builtin` | Use isolated ESLint core rules. Enable each one explicitly, e.g. `"rules": { "eslint/no-debugger": "error" }`. |
| `off` | Disable the general ESLint integration without disabling Doctor's Vue checks. |

To select a specific flat config, set `"eslint": { "mode": "project", "configFile": "./eslint.config.mjs" }`. `eslint.configFile` accepts an absolute or project-root-relative path in `auto` or `project` mode. It is **not** the CLI `--config` path. Scoped discovery supports ESLint 9's directory lookup and ESLint 10's per-file lookup.

- **Rule IDs:** prepend `eslint/` to the project's ID, preserving aliases: `vue/no-mutating-props` becomes `eslint/vue/no-mutating-props`. Doctor preserves ESLint's per-file severity and location unless you override severity in `rules`. Change options and file matching in ESLint, not Doctor.
- **Files:** ESLint ignores affect only ESLint. Configured extensionless files and processor-generated virtual files are supported. Even if Doctor cannot parse an SFC, project ESLint can still check its readable source with its own parser.
- **Failures:** missing ESLint, an invalid config, or a plugin/loader that cannot load stops the run; there is no built-in fallback. Meet the project's Node and TypeScript-config loader requirements. A per-file read, parse or type-analysis failure leaves a coverage gap.

## Connect an installed component library

Doctor checks libraries it sees in component imports or global plugin registrations; it doesn't scan every dependency. Use `ui.libraries` for a package the consuming project can resolve, including a non-top-level dependency. For example, if `@ui` imports components from Element Plus:

```ts
import { defineDoctorConfig } from '@daguanren21/vue-doctor'

export default defineDoctorConfig({
  ui: {
    libraries: [{ package: 'element-plus', aliases: ['@ui'] }],
    runtimeContracts: true
  }
})
```

A package name alone also works: `libraries: ['element-plus']`. Set `autoDetect: false` to check only listed libraries. By default Doctor reads published metadata and type declarations. Enable `runtimeContracts` to supplement them from published source; see [what counts as contract evidence](./reports.md#contract-evidence-sources).

### Project aliases and application ownership

When a global component cannot be resolved, check how the consuming file reaches the application that installed it. `ui.libraries[].aliases` identifies a **library**; it does not configure module resolution for your application:

- **Path aliases:** declare [`compilerOptions.paths`](https://www.typescriptlang.org/tsconfig/paths.html) in the consuming package's `tsconfig.json` (`jsconfig.json` if no tsconfig). Local JSONC `extends`, mapping-relative targets and ordered fallbacks are supported. Exact matches win, then longest prefix, then declaration order. Doctor does not assume `@ = src`, execute bundler config, or follow type-only imports, declaration redirects or aliases/symlinks outside the package.
- **Global registration:** a Vue 3 plugin belongs to the app that installed it. Vue 2 constructor registrations must reach the matching root instance through eager imports, including entry or router modules. Lazy/conditional installs don't prove availability. For a file outside that graph, use a local import/registration or make its actual application import path discoverable.
- **[Vite glob imports](https://vite.dev/guide/features.html#glob-import):** static relative, root or single-target alias patterns, arrays and exclusions can establish reachability, not extra diagnostic targets. Only `{ eager: true }` establishes eager imports; `Object.keys(import.meta.glob(...))` contributes no imports. Dynamic patterns/options, resource queries, ambiguous aliases and paths needing normalization after a wildcard stay unresolved. Dependency directories, nested packages and escaping symlinks are excluded.

**Vue built-ins:** on a confirmed Vue 3 runtime, `Transition`, `TransitionGroup`, `KeepAlive`, `Teleport` and `Suspense` aren't UI-library components. An imported alias must actually be exposed to the template. In the Options API, register the member (`components: { Group: Runtime.TransitionGroup }`), not the namespace. A static `is="vue:..."` uses its redirected target. Unknown globals, unsupported Vue subpaths and an unconfirmed Vue identity do not get this exemption.

## Local suppression with audit

To allow one known exception, name the rule and explain why in a real script, HTML/template or CSS-family comment:

```ts
// vue-doctor-disable-next-line vue-shallow-ref-nested-mutation -- A later triggerRef notifies subscribers
state.value.count++
```

Use `vue-doctor-disable-line` for the comment's own line. For multiline comments, `disable-next-line` starts after the closing delimiter. Strings, wildcard codes and file-wide disables do not suppress findings.

An applied directive removes the finding from active diagnostics and severity gates, **not** from its execution record or coverage. Inspector's Audit view and `suppressionAudit` retain the original finding, ID, location and reason; invalid, unknown and unused directives are visible there too.
