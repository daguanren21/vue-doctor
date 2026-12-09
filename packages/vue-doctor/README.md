# <img src="https://raw.githubusercontent.com/daguanren21/vue-doctor/main/packages/inspector-ui/design/logo/badge.svg" width="32" height="32" alt=""> Vue Doctor

[Documentation](https://daguanren21.github.io/vue-doctor/en/docs/) · [Quick start](./docs/guide/quickstart.md) · [npm](https://www.npmjs.com/package/@daguanren21/vue-doctor) · [简体中文](./README.zh-CN.md)

Vue Doctor checks Vue 2.7 and Vue 3 projects against the Vue version and component libraries they actually use. It shows which line triggered a finding and why.

## What does it catch?

- **An API the app can't use.** `useTemplateRef()` is available in Vue 3.5, but not in Vue 2.7. Doctor checks each app against its own installation.
- **A component used incorrectly.** If an installed component requires a prop and a template omits it, Inspector shows the component definition alongside the line that uses it.

Keep your linters. Doctor adds checks that depend on the packages installed in your project and tells you what it couldn't scan. No findings doesn't mean everything was checked.

## Install and scan

From the Vue project you want to check, with Node.js 26:

```sh
npm install --save-dev @daguanren21/vue-doctor
npx vue-doctor
```

- **Inspect a finding:** `npx vue-doctor --inspect` opens the local [Inspector](./docs/guide/inspector.md). Select a finding to see its source and suggested fix, when available.
- **Check a pull request in CI:** `npx vue-doctor --fail-on error --fail-on-incomplete-coverage` fails the job on errors or an incomplete scan. [CI configuration](./docs/guide/configuration.md)
- **Connect an agent:** `npx vue-doctor mcp .` starts a local MCP server so an agent can read the report and rescan after a fix. [MCP setup](./docs/guide/mcp.md)

For [Vite integration](./docs/guide/usage.md), [JSON reports](./docs/guide/reports.md), or [custom rules](./docs/guide/custom-rules.md), see the guides.

## Run from source

After cloning this repository, use Node.js 26.12.1 and pnpm 12.15.0. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/vue-doctor/dist/cli.mjs ../my-vue-app --inspect
```

Replace `../my-vue-app` with the path to your Vue project. To run the documentation site instead, run `pnpm docs:dev` after installing dependencies and open the URL it prints.
