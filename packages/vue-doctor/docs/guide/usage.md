# CLI and build-tool integrations

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./usage.zh-CN.md)

Use the CLI for a report you can read, save or use in CI. Use a build adapter for warnings in your usual dev server or build. Neither applies source changes.

## CLI

With [Vue Doctor installed in the project](./quickstart.md#install-and-scan), run this from its root. These examples use pnpm; for an npm project, use `npx vue-doctor` in place of `pnpm exec vue-doctor`.

```bash
pnpm exec vue-doctor
```

The summary names the project, counts diagnostics by severity and reports coverage. No Doctor manifest is needed: Vue, Vite, Nuxt and component libraries are detected in the project. To change the project root, pass a directory. To keep the root but limit diagnostic targets, pass `--scope`:

```bash
pnpm exec vue-doctor ../my-vue-app
pnpm exec vue-doctor --scope src/features/account
```

In an interactive terminal the CLI prints scan progress and elapsed time. Above 10 findings, the summary groups by severity and rule, errors first. It shows up to eight groups and two locations per group; counts and exit gates still use the full report. Check `Coverage` even when there are no findings.

### Choose an output

| If you need… | Run |
| --- | --- |
| Every diagnostic, with evidence and suggested fixes | `pnpm exec vue-doctor --verbose` |
| An interactive [Inspector](./inspector.md) | `pnpm exec vue-doctor --inspect` (stop with `Ctrl+C`) |
| A complete [raw report](./reports.md) on disk, instead of a summary | `pnpm exec vue-doctor --json-out doctor-report.json` |
| Only JSON on stdout, for a script or pipe | `./node_modules/.bin/vue-doctor --json` |

For a JSON pipe, use the local executable directly: a package-manager wrapper can add its own output. With `--json --inspect`, the Inspector URL goes to stderr. With `--json-out`, an interactive terminal confirms the file path.

To give the command a project-local name, add a `doctor` script to `package.json`:

```json
{
  "scripts": {
    "doctor": "vue-doctor"
  }
}
```

Run it with `pnpm run doctor`. For a failing CI check rather than a local summary, see [configuration and CI](./configuration.md).

## Build tools

Install `@daguanren21/vue-doctor` **in the project** so the config can import it; a global CLI installation isn't enough. Use the entry for your existing build tool and keep the rest of the project's plugins.

### Vite

Add `vueDoctor()` to `vite.config.ts`. For a Vue 3 project already using `@vitejs/plugin-vue`:

```ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { vueDoctor } from '@daguanren21/vue-doctor/vite'

export default defineConfig({
  plugins: [vue(), vueDoctor()]
})
```

Start your usual Vite dev server. Findings appear as non-blocking warnings. Open Doctor in the Vite DevTools hub if installed; otherwise open `/vue-doctor/` on the dev server. The raw JSON endpoint is `/vue-doctor/api/report.json`. To keep warnings but disable the Inspector, use `vueDoctor({ inspector: false })`.

### webpack and Rspack

Add the matching adapter to the `plugins` array of your existing config. For webpack:

```ts
import vueDoctor from '@daguanren21/vue-doctor/webpack'

export default {
  plugins: [vueDoctor()]
}
```

For Rspack:

```ts
import vueDoctor from '@daguanren21/vue-doctor/rspack'

export default {
  plugins: [vueDoctor()]
}
```

Start the project in `development` mode. Doctor emits compilation warnings; it does **not** add Vite's Inspector middleware to either dev server.

### Rollup, Rolldown and esbuild

Use `@daguanren21/vue-doctor/rollup`, `@daguanren21/vue-doctor/rolldown` or `@daguanren21/vue-doctor/esbuild`, respectively. Each exports the plugin as its default export. For example, in an existing Rollup config:

```ts
import vueDoctor from '@daguanren21/vue-doctor/rollup'

export default {
  input: 'src/main.js',
  plugins: [vueDoctor()]
}
```

For Rolldown use the `/rolldown` import in its config; for esbuild add the `/esbuild` plugin to the `plugins` array of your `build()` options. Run your normal build. These three hosts run Doctor at build time by default, with non-blocking warnings and no application modules injected.

### Choose when to scan

Vite, webpack and Rspack default to `run: 'serve'`. Use `'build'` for production builds or `'both'` for both modes. For example, to check one feature at build time:

```ts
vueDoctor({
  run: 'build',
  scope: 'src/features/account',
  config: {
    rules: {
      'component-prop-type-mismatch': 'error'
    }
  }
})
```

All six adapters use the same analysis. To fail a CI job on findings or incomplete coverage, use the CLI's [CI settings](./configuration.md), not build warnings.

Use `/unplugin` only if you need the full multi-host [`unplugin`](https://github.com/unjs/unplugin) API. In strict TypeScript projects that entry may require optional types for other hosts. The single-host entries, standalone CLI, root API and rule-authoring entries don't have that requirement.
