# Rules and Vue version support

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./rules.zh-CN.md)

Start with the Vue installation a workspace package actually uses. Then look up a rule to see what it checks and whether to enable it.

## Check the installed Vue version

Run this from the consuming project:

```bash
pnpm exec vue-doctor --json-out doctor-report.json
pnpm exec vue-doctor rules list vue
pnpm exec vue-doctor rules explain vue-prefer-use-template-ref
```

In the report, `inventory.vue.installedVersion` describes the root installation. In a mixed workspace, look at `projectContext.packages[]`: match the target file to its package and read **that package's** `inventory.vue.installedVersion`. A hoisted install can supply it; a range in `dependencies` or `peerDependencies` cannot.

| Runtime | Examples of version-dependent checks |
| --- | --- |
| Vue 2.7 | `.sync`, `.native` and filters are valid Vue 2 syntax. Checks account for observer/readonly target limits, async `setup()` and async components. |
| Vue 3 | Checks use Vue 3 app/setup context and computed readonly semantics. `v-memo` requires 3.2+. |
| Vue 3.4+ | `watch` supports `once`; paired model props and `update:*` events can use `defineModel()`. |
| Vue 3.5+ | Numeric `deep`, watcher/scope pause and resume, `onWatcherCleanup()`, `useId()`, `useTemplateRef()` and `app.onUnmount()` are available. |
| Earlier than Vue 2.7 or an unsupported major | Reported as `unsupported`, not treated as the latest Vue. |
| No resolved version | Reported as `unknown`. Version-independent checks can still run; version-dependent checks cannot assume compatibility. |

A compatibility error means the installed runtime does **not** support the API. A migration hint suggests a supported alternative to code that may still work. For example, on Vue 3.5+, `const input = ref(null)` paired with `<input ref="input">` can become `const input = useTemplateRef('input')` (import `useTemplateRef` from `vue`). The explicit key lets Vue tooling infer the referenced element; the old form is not an error. See [Vue's template ref guide](https://vuejs.org/guide/essentials/template-refs.html#accessing-the-refs).

## Choose which rules to run

Doctor checks the consuming package's Vue APIs, reactivity, watchers, lifecycle and component-library contracts. Keep `eslint-plugin-vue` for the project's syntax and style policy. Doctor rules that overlap with it are generally opt-in. Enable just the hints you want in `doctor.config.json`:

```json
{
  "rules": {
    "vue-prefer-define-model": "info",
    "vue-prefer-use-template-ref": "info"
  }
}
```

`rules list` shows registered rules, **not** which checks passed. `rules explain <code>` gives the problem and remediation. Use the [report's execution records](./reports.md) to tell a disabled rule from one that ran and found nothing.

| If you're reviewing… | Look for… |
| --- | --- |
| Watchers | `watch(state.count, ...)` passes a snapshot; use `watch(() => state.count, ...)`. Check cleanup before stale async work, `watchEffect` tracking after `await`, self-updating watchers, and state better expressed as `computed()`. |
| Reactive state | Nested `shallowRef` changes need replacement or `triggerRef()`. Keep `reactive()` proxy identity stable; watch for shallow/readonly writes, invalid `toRefs()` targets, retained `toRaw()` results and incorrect `customRef` usage. |
| Lifecycle and scopes | Check SSR setup for browser APIs, stop detached `effectScope()` instances, and do not reuse a stopped scope. Keep template-ref keys in sync and let Vue write the ref. |
| Installed UI components | Check props, events, payloads, slots, `v-model` and attribute fallthrough against the installed library. If the package doesn't establish support, [inspect coverage](./reports.md) before changing a component. |

Vue API checks follow imports from `vue`, including aliases and namespace imports. A locally shadowed name is not a Vue API; a bare auto-import needs integration evidence. Compiler macros are recognized in unshadowed `<script setup>` usage.

## Optional Vue 3 checks

These five checks draw on [Vue AI Skills](https://github.com/vuejs-ai/skills); no skill installation is needed. Enable a code in `rules` as above. None of them runs as a Vue 3 check against Vue 2 or an unknown runtime.

| Rule | What triggers it |
| --- | --- |
| `vue-computed-async-getter` | A Vue `computed()` has an inline async getter. |
| `vue-computed-source-mutation` | A getter directly writes to external reactive state, or sorts/reverses a known source array in place. Getter-local state, array copies, setters and deferred callbacks don't count; indirect helper, alias and class effects aren't inferred. |
| `vue-event-passive-prevent` | A native HTML/SVG listener combines `.passive` and `.prevent`. Excludes custom/dynamic components and VNode hooks. |
| `vue-memo-invalid-dependencies` | On 3.2+, `v-memo` takes a literal scalar or object instead of an array. `[]` is valid; an unknown expression is not rejected. |
| `vue-transition-group-mode` | A static `TransitionGroup` has a known nonempty `mode`; it cannot order list transitions. |

These are behavior checks, not a mandate to adopt TypeScript or Composition API. A computed getter's previous-value parameter is valid on 3.4+. See Vue's guidance on [computed getters](https://vuejs.org/guide/essentials/computed.html#getters-should-be-side-effect-free), [event modifiers](https://vuejs.org/guide/essentials/event-handling.html#event-modifiers), [`v-memo`](https://vuejs.org/api/built-in-directives.html#v-memo) and [`TransitionGroup`](https://vuejs.org/guide/built-ins/transition-group.html#differences-from-transition).

## ESLint and Doctor rule ownership

For a project preset, keep plugins, rule options and file overrides in `eslint.config.*`. To use isolated core rules instead, choose `eslint.mode: 'builtin'` and explicitly enable codes like `eslint/no-debugger` or `eslint/eqeqeq`. See [project ESLint configuration](./configuration.md#project-eslint) for supported modes. If neither the built-ins nor an existing ESLint rule fits, [write a custom check](./custom-rules.md).
