# Quick start

[Guide](./README.md) · [简体中文](./quickstart.zh-CN.md)

Run Vue Doctor from an existing Vue 2.7 or Vue 3 app with its dependencies installed. Use Node.js 26 (supported: `^22.18.0 || >=24.11.0`); no dev server is required.

## Install and scan

```sh
npm install --save-dev @daguanren21/vue-doctor
npx vue-doctor
```

The terminal prints findings and the scan status. Use `npx vue-doctor --inspect` to open a finding in your browser. Keep that terminal running while you use Inspector; press `Ctrl+C` to stop it.

## Follow one finding

To reproduce the list warning from the demo, add this entry to `rules` in your Doctor configuration. If you have no configuration yet, create `doctor.config.json` in the app root:

```json
{ "rules": { "vue-template-v-for-key": "warning" } }
```

Save this component as `src/OrbitList.vue` in a scratch Vue app:

```vue
<script setup>
const orbits = [{ id: 'luna' }, { id: 'atlas' }]
</script>

<template>
  <ul>
    <li v-for="orbit in orbits">{{ orbit.id }}</li>
  </ul>
</template>
```

Run `npx vue-doctor --scope src/OrbitList.vue`. The `vue-template-v-for-key` warning points to the repeated `<li>` on line 7. Give Vue a stable key:

```vue
<li v-for="orbit in orbits" :key="orbit.id">{{ orbit.id }}</li>
```

Run the same command again. **That warning** should disappear. A partial or blocked scan is not a clean result; [read the report](./reports.md) to see what was checked.

## Next steps

- [Inspect a finding and its source](./inspector.md).
- [Fail CI on errors or incomplete scans](./configuration.md).
- [Hand a selected finding to your agent](./mcp.md).
