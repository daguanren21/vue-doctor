import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, version as viteVersion } from 'vite'
import { createDoctorAnalysisSession, runDoctor } from '../packages/runner/dist/index.mjs'
import { createVueDoctorPlugin } from '../packages/unplugin/dist/index.mjs'
import { checkSessionBudget, refreshPercentiles } from './session-budget.mjs'

const check = process.argv.includes('--check')
if (check) assert.equal(typeof globalThis.gc, 'function', 'Vite heap checks require node --expose-gc')
const edits = 1_000
const windowSize = 50
const rule = 'vue-security-restrict-v-html'
const root = await mkdtemp(join(tmpdir(), 'vue-doctor-vite-session-'))
const app = join(root, 'src/App.vue')
const cacheSetting = process.env.VUE_DOCTOR_DISABLE_CACHE
process.env.VUE_DOCTOR_DISABLE_CACHE = '1'

try {
  await mkdir(join(root, 'src'))
  await Promise.all([
    writeFile(join(root, 'package.json'), JSON.stringify({ private: true, dependencies: { vue: '3.5.39' } })),
    writeFile(join(root, 'src/main.ts'), "import { createApp } from 'vue'\nimport App from './App.vue'\ncreateApp(App).mount('#app')\n"),
    writeFile(join(root, 'src/Badge.vue'), '<template><span>Badge</span></template>\n'),
    writeFile(app, component(0))
  ])
  const metrics = await benchmark()
  const afterClose = memory()
  const processPeakRssKiB = process.resourceUsage().maxRSS
  const summary = {
    benchmark: metrics.benchmark, edits, coldMs: metrics.initial.startupMs,
    refreshP50Ms: metrics.refreshP50Ms, refreshP95Ms: metrics.refreshP95Ms,
    peakRssMiB: processPeakRssKiB / 1024,
    heapGrowthMiB: Math.max(0, metrics.windows.at(-1).heapUsedBytes - metrics.initial.heapUsedBytes) / 1024 ** 2
  }
  const json = JSON.stringify({ ...metrics, ...summary, afterClose, processPeakRssKiB })
  console.log(check ? JSON.stringify(summary) : json)
  if (process.env.VUE_DOCTOR_VITE_BENCH_JSON) await writeFile(process.env.VUE_DOCTOR_VITE_BENCH_JSON, `${json}\n`)
  if (check) checkSessionBudget(metrics.benchmark, summary, { heap: true })
} finally {
  if (cacheSetting === undefined) delete process.env.VUE_DOCTOR_DISABLE_CACHE
  else process.env.VUE_DOCTOR_DISABLE_CACHE = cacheSetting
  await rm(root, { recursive: true, force: true })
}

async function benchmark() {
  let session
  const plugin = createVueDoctorPlugin({
    scope: 'src', inspector: false,
    config: { gitAttribution: false, eslint: { mode: 'off' }, rules: { [rule]: 'warning' } }
  }, {
    runDoctor,
    createAnalysisSession(options) {
      assert.equal(session, undefined, 'Vite must reuse one runner session')
      session = createDoctorAnalysisSession(options)
      return session
    }
  })
  const events = ['all', 'error', 'close']
  const counts = watcher => Object.fromEntries(events.map(event => [event, watcher.listenerCount(event)]))
  let baseline
  const start = performance.now()
  const server = await createServer({
    root, configFile: false, envFile: false, publicDir: false, appType: 'custom', logLevel: 'silent',
    plugins: [{
      name: 'measure-vite-watchers',
      enforce: 'pre',
      configureServer(server) { baseline = counts(server.watcher) }
    }, plugin],
    optimizeDeps: { noDiscovery: true, include: [] },
    // Ignore OS events for the entire fixture: delayed setup events for src/
    // and main.ts would invalidate unrelated facts. Emit one change per write below.
    server: { middlewareMode: true, hmr: false, ws: false, watch: { ignored: () => true } }
  })
  const { watcher } = server
  // Vite may install its own error listener before plugin registration.
  const listeners = () => Object.fromEntries(events.map(event => [event, watcher.listenerCount(event) - baseline[event]]))
  try {
    const startupMs = performance.now() - start
    assert.equal(server.httpServer, null)
    const attached = listeners()
    assert.deepEqual(attached, { all: 1, error: 1, close: 1 })
    const cold = session.getStats()
    assert.equal(cold.runsCompleted, 1, 'Vite buildStart must perform the initial scan')
    checkReport(session.getLatestReport(), 0)
    const initial = { startupMs, ...memory(), factCacheEntries: cold.source.factCacheEntries, listeners: attached }
    const windows = []
    const samples = []
    for (let first = 1; first <= edits; first += windowSize) {
      const before = session.getStats()
      const durations = []
      const started = performance.now()
      for (let edit = first; edit < first + windowSize; edit++) {
        await writeFile(app, component(edit))
        const refresh = performance.now()
        watcher.emit('all', 'change', app)
        // Read the plugin-owned session, never invalidate it directly or start a fresh runner.
        const report = await session.run()
        durations.push(performance.now() - refresh)
        assert.equal(session.getStats().source.parseCount - before.source.parseCount, edit - first + 1,
          `Edit ${edit} must reparse exactly one file`)
        checkReport(report, edit)
      }
      const durationMs = performance.now() - started
      const after = session.getStats()
      const delta = {}
      for (const key of ['generation', 'runsStarted', 'runsCompleted', 'runsFailed']) delta[key] = after[key] - before[key]
      for (const key of ['sourceReads', 'parseCount', 'factCacheHits', 'factCacheMisses']) delta[key] = after.source[key] - before.source[key]
      assert.equal(delta.runsStarted, windowSize)
      assert.equal(delta.runsCompleted, windowSize)
      assert.equal(delta.runsFailed, 0)
      assert.equal(after.inFlightRuns, 0)
      assert.equal(delta.parseCount, windowSize)
      assert.equal(delta.factCacheHits, 2 * windowSize, 'main.ts and Badge.vue must stay cached')
      assert.equal(after.source.factCacheEntries, cold.source.factCacheEntries, 'Old App.vue revisions retained')
      assert.deepEqual(listeners(), attached)
      samples.push(...durations)
      windows.push({ first, last: first + windowSize - 1, durationMs,
        ...refreshPercentiles(durations),
        delta, factCacheEntries: after.source.factCacheEntries, factCacheBytes: after.source.factCacheBytes, ...memory() })
    }

    // Close through Vite before watcher.close() can mask a missing plugin listener teardown.
    await server.environments.client.pluginContainer.close()
    const closed = session.getStats()
    const detached = listeners()
    assert.deepEqual(detached, { all: 0, error: 0, close: 0 })
    assert.equal(closed.runsStarted, edits + 1)
    assert.equal(closed.source.factCacheEntries, 0)
    assert.equal(closed.source.factCacheBytes, 0)
    assert.equal(session.getLatestReport(), undefined)
    await assert.rejects(session.run(), /closed/)
    return { benchmark: 'vite-session', node: process.version, viteVersion, gc: Boolean(globalThis.gc),
      edits, windowSize, initial, windows, ...refreshPercentiles(samples), closed: { runsCompleted: closed.runsCompleted,
        runsFailed: closed.runsFailed, factCacheEntries: closed.source.factCacheEntries, listeners: detached } }
  } finally {
    await server.close()
    assert.equal(watcher.closed, true)
  }
}

function component(edit) {
  return `<script setup>
import Badge from './Badge.vue'
const content = 'Revision ${edit}'
</script>
<template><Badge />${edit % 2 ? '<article v-html="content" />' : '<article>{{ content }}</article>'}</template>
`
}

function checkReport(report, edit) {
  assert.equal(report.run.generation, edit, `Missed or duplicate watcher invalidation on edit ${edit}`)
  assert.equal(report.coverage.source.scannedFileCount, 3)
  assert.equal(report.coverage.source.failedFiles.length, 0)
  assert.equal(report.diagnostics.length, edit % 2, `Stale diagnostics on edit ${edit}`)
  if (edit % 2) {
    assert.equal(report.diagnostics[0].code, rule)
    assert.equal(report.diagnostics[0].primaryLocation.file, 'src/App.vue')
  }
}

function memory() {
  globalThis.gc?.()
  const { rss, heapUsed, external } = process.memoryUsage()
  return { rssBytes: rss, heapUsedBytes: heapUsed, externalBytes: external }
}
