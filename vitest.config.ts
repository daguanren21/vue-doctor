import { availableParallelism } from 'node:os'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    maxWorkers: Math.min(4, availableParallelism()),
    include: ['packages/**/*.test.ts', 'scripts/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'packages/rule-pack-company/**']
  },
  resolve: {
    alias: {
      '@daguanren21/vue-doctor-rule-pack-eslint': new URL('./packages/rule-pack-eslint/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rules-eslint': new URL('./packages/rules-eslint/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector-protocol': new URL('./packages/inspector-protocol/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-component-library': new URL('./packages/component-library/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-core/domains': new URL('./packages/core/src/domains.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-core/report-schema': new URL('./packages/core/src/report-schema.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-core': new URL('./packages/core/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-diagnostic-reference': new URL('./packages/diagnostic-reference/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector/host': new URL('./packages/inspector/src/host.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector/mcp': new URL('./packages/inspector/src/mcp.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector/devframe': new URL('./packages/inspector/src/devframe.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector/protocol': new URL('./packages/inspector/src/protocol.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector/store': new URL('./packages/inspector/src/report-store.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-inspector': new URL('./packages/inspector/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rule-pack-component-library/rules': new URL('./packages/rule-pack-component-library/src/rules.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rule-pack-component-library': new URL('./packages/rule-pack-component-library/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rule-pack-vue/rules': new URL('./packages/rule-pack-vue/src/rules.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rule-pack-vue': new URL('./packages/rule-pack-vue/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-runner/report-policy': new URL('./packages/runner/src/report-policy.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-runner': new URL('./packages/runner/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-rules': new URL('./packages/rules/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-source': new URL('./packages/source/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-unplugin/session': new URL('./packages/unplugin/src/session.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-unplugin': new URL('./packages/unplugin/src/index.ts', import.meta.url).pathname,
      '@daguanren21/vue-doctor-vite': new URL('./packages/vite/src/index.ts', import.meta.url).pathname
    }
  }
})
