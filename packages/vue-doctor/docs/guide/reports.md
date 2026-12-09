# Reports and coverage

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./reports.zh-CN.md)

A report answers two different questions: **what did Doctor find, and what was it able to check?** Read `diagnostics` and `coverage` together.

## When a run is clean

| What you see | What to do |
| --- | --- |
| Active diagnostics | Open a finding's `primaryLocation` and read its `evidence` and `fixes`. A run can have findings **and** incomplete coverage. |
| No diagnostics, but `partial` or `blocked` coverage, or a required skipped check | Report **incomplete**, not clean. Follow the skipped check or coverage problem to the missing file, version or contract. |
| No diagnostics, `complete` coverage and no required skipped checks | Clean **for this run's targets and enabled checks**. An empty target set isn't a check of the entire project. |

An exit code of `0` means the configured [CI gates](./configuration.md) did not fail, not necessarily that the run was clean. Likewise, an empty filtered view in [Inspector](./inspector.md) is not the full report.

## JSON reports

Save the report for later, or send it to a tool on stdout:

```bash
pnpm exec vue-doctor --json-out .vue-doctor/report.json
./node_modules/.bin/vue-doctor --json
```

The CLI, build integration and JavaScript API use the same `DoctorReport`. Start with the fields that answer your question:

| Question | Fields to read |
| --- | --- |
| What did I scan? | `run.target.mode`, `scopes` and `files` under `run.target` distinguish the project, a scope and an explicit file selection. `inventory` describes installed packages; `projectContext` relates files to packages, applications and registrations. |
| Where is the problem? | `diagnostics[]` has `code`, `severity`, `confidence`, `message`, source evidence and suggested fixes. `domain`, `tags` and `rulePack` help group findings; a finding counts once under its primary domain. |
| Did the rule run? | `checks[]` records built-in and external rule execution. Distinguish `disabled` or `not-applicable` from `partial` or `unavailable`. `manual`, `runtime` and `policy-pending` still need verification. `skippedChecks[]` gives reasons and flags required skips. |
| Why is coverage incomplete? | In `coverage.source`, inspect `discoveryIssues` for inaccessible targets, `failedFiles` for unreadable or unparsed blocks, and `contextIssues` for unresolved imports or ownership. For a library, inspect `coverage.componentLibraries[].problems` and `contractSources`. |
| Is there coverage for this domain? | `domainCoverage[]` distinguishes `not-covered`, `not-reported`, `partial` and `complete`. `ruleCount` counts definitions, not successful checks. Detecting Vite does not mean any Vite rule ran. |
| Which rules and exceptions were in effect? | `ruleCatalogs` holds serializable rule metadata, including project ESLint rules without findings. `rulePacks` describes explicitly enabled external packs. `suppressionAudit` retains directives and the findings they suppressed. |

### Locations, IDs and suggested fixes

`primaryLocation.precision` is `file`, `line`, `point` or `range`. Lines and columns, when present, start at 1; a range excludes its end. An absent column is unknown, not column 1.

Use `diagnostics[].id` rather than the array index to match findings across runs. Its `vd1:` fingerprint is independent of checkout directory, Git attribution, severity overrides and ordering. Changes to the source location or evidence can change the ID.

`fixes` contains suggestions (`kind: 'suggestion'`); optional `edits` contains explicit text replacements. Inspector previews them without applying them. Current reports use `schemaVersion: 1`; unversioned reports are legacy v0. Inspector rejects unsupported future versions.

## Contract evidence sources

If the report questions an installed component, check the library's `contractSources` for the **file** supporting the conclusion. Doctor uses package adapters, Web Types and Vetur metadata (including explicitly documented slot names), and TypeScript declarations. If these leave gaps, [enable `ui.runtimeContracts`](./configuration.md) to also inspect published source.

For runtime-only components, a matching filename isn't enough. Doctor needs a public export traceable through package-local ESM/CommonJS or supported webpack entry/source maps. Missing, stale or out-of-package source maps don't count. Supported sources include SFCs and named components default-exported from JS, JSX, TS or TSX, including imported Vue `defineComponent()` wrappers. Doctor doesn't execute prop defaults or mixin factories.

### Why a component check is skipped instead of reported

| Usage | What Doctor must establish |
| --- | --- |
| Unknown prop or fallthrough attribute | Both the prop list and attribute fallthrough must rule the name out. `$attrs` forwards to another target; that component must declare or forward the attribute, or an installed DOM type must allow it on the native root. Unresolved forwarding stays partial. Enable `component-attribute-unverified` at `info` for per-use details. |
| Prop value or spread | `count="1"` is text; `:count="1"` is numeric. Boolean casting depends on the declared constructors and their order. Unresolved dynamic values aren't type matches. An unknown `v-bind` spread blocks a required-prop check only if an explicit prop or version-correct model hasn't already supplied it. |
| Missing event, slot or model event | A closed list can rule out a name; an open list accepts it. An unknown or conflicting list leaves a required skip. Observing a literal `$emit` or verified `setup` emitter proves **that name**, not a complete list. Vue 2 `.native` targets the root DOM, not a component event. |
| Event payload | Handlers may rename, omit or ignore parameters. A known event with a handler that ignores its payload needs no argument signature. For a handler that requires arguments, Doctor reports a mismatch only if **every** overload supplies too few. Optional/rest parameters count. An event name in Vetur, or in Web Types without an explicit argument list, does not mean zero arguments. |
| `v-model` | Vue 3 uses `modelValue` / `update:modelValue` or the named model. Vue 2 needs a static `model` option or verified `value` / `input` defaults. Dynamic mappings, unknown Vue versions and unreadable inherited options leave required skips. Vue 2 `<template functional>` doesn't establish stateful fallthrough or a default model. |

Runtime event evidence respects scope and overrides: a shadowed `$emit`, reassigned emitter, nested class method or overwritten watcher is not the component emitter. Static package-local `extends` and mixins can supply options; overridden methods, escaped options and inherited `setup` callbacks aren't proof of an event. In SFCs, `<script setup>` takes precedence over an inherited or ordinary `setup`. An unresolved handler or dynamic forwarding target remains unknown.

## JavaScript API

Use the public summary instead of maintaining a separate clean predicate:

```ts
import { runDoctor, summarizeDoctorReport } from '@daguanren21/vue-doctor'

const report = await runDoctor()
const { isClean, diagnosticCount, requiredSkippedCheckCount } = summarizeDoctorReport(report)
console.log({ isClean, diagnosticCount, requiredSkippedCheckCount, coverage: report.coverage.status })
```

`runDoctor()` defaults to the current directory. Pass `root` for another project, `scope` for a subpath, or `files` for a root-relative or absolute allowlist **within** the effective scope. `files: []` gives a fresh zero-target report; an invalid scope is still a coverage problem. Application entries outside the targets can provide context without becoming targets themselves.

If you call `diagnoseComponentLibraryUsageResult` directly, pass `vueVersion` and, in mixed workspaces, per-file `vueVersions`. An explicitly unresolved per-file version does not inherit the root version. Low-level `analyzeComponentLibraries` callers should supply the same `vueVersions` so coverage and diagnosis agree.
