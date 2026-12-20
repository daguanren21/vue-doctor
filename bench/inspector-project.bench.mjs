import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDoctorAnalysisSession } from '../packages/vue-doctor/dist/index.mjs'

// Exercise real imports, composables and templates without editing the checkout.
const root = fileURLToPath(new URL('../packages/inspector-ui/', import.meta.url))
const panel = 'src/components/EvidencePanel.vue'
const check = process.argv.includes('--check')
const disk = check || process.argv.includes('--disk-cache')
const cache = disk ? await mkdtemp(join(tmpdir(), 'vue-doctor-inspector-')) : undefined
if (cache) {
  process.env.VUE_DOCTOR_CACHE_DIR = cache
  delete process.env.VUE_DOCTOR_DISABLE_CACHE
} else {
  process.env.VUE_DOCTOR_DISABLE_CACHE = '1'
}
const session = createDoctorAnalysisSession({ root, scope: 'src', config: { gitAttribution: false } })
const samples = { warm: [], panel: [] }
try {
  const started = performance.now()
  const initial = await session.run()
  const coldMs = performance.now() - started
  const coldPhases = session.getStats().lastRun.phases
  const files = initial.run.target.files
  assert(files.includes(panel) && files.includes('src/App.vue'))
  assert.equal(initial.coverage.source.failedFiles.length, 0)
  const count = initial.coverage.source.scannedFileCount
  assert(count > 1)
  assert(initial.projectContext.files.length > 1, 'Missing application entry graph')
  assert(initial.coverage.componentLibraries.some(library => library.package.canonicalName === 'reka-ui' && library.status !== 'blocked'),
    'Inspector benchmark requires usable reka-ui contracts')
  for (let round = 0; round < 7; round++) {
    for (const scenario of round % 2 ? ['panel', 'warm'] : ['warm', 'panel']) {
      const invalidatePanel = scenario === 'panel'
      const before = session.getStats().source
      const start = performance.now()
      session.invalidate(invalidatePanel ? panel : [])
      const report = await session.run()
      const totalMs = performance.now() - start
      const { source: after, lastRun } = session.getStats()
      samples[scenario].push({ totalMs, phases: lastRun.phases })
      assert.equal(after.factCacheHits - before.factCacheHits, count - Number(invalidatePanel))
      assert.equal(after.parseCount - before.parseCount, Number(invalidatePanel && !disk))
      for (const key of ['diagnostics', 'coverage', 'checks', 'skippedChecks', 'projectContext']) {
        assert.deepEqual(report[key], initial[key], `${key} changed on an unchanged project`)
      }
    }
  }
  const metrics = {
    benchmark: 'inspector-project', disk, files: count, graphFiles: initial.projectContext.files.length,
    diagnostics: initial.diagnostics.length, coldMs, coldPhases,
    warm: summarize(samples.warm), panel: summarize(samples.panel),
    peakRssMiB: process.resourceUsage().maxRSS / 1024
  }
  console.table({ warm: metrics.warm, [disk ? 'reload panel' : 'reparse panel']: metrics.panel })
  console.log(JSON.stringify(metrics))
  if (process.env.VUE_DOCTOR_PROJECT_BENCH_JSON) {
    await writeFile(process.env.VUE_DOCTOR_PROJECT_BENCH_JSON, JSON.stringify({ ...metrics, samples }, null, 2) + '\n')
  }
  if (check) {
    const { inspector } = JSON.parse(await readFile(new URL('./doctor-run.baseline.json', import.meta.url), 'utf8'))
    for (const row of [metrics.warm, metrics.panel]) {
      for (const [metric, budget] of Object.entries(inspector.limits)) {
        assert(Number.isFinite(row[metric]) && row[metric] <= budget, `Inspector ${metric} ${row[metric]} exceeds ${budget} ms`)
      }
    }
  }
} finally {
  await session.close()
  if (cache) await rm(cache, { recursive: true, force: true })
}

function summarize(rows) {
  const times = rows.map(row => row.totalMs).sort((a, b) => a - b)
  const middle = Math.floor(times.length / 2)
  const phaseMedian = name => rows.map(row => row.phases[name]).sort((a, b) => a - b)[middle]
  return {
    samples: times.length, minMs: times[0], medianMs: times[middle], maxMs: times.at(-1),
    projectContextMs: phaseMedian('projectContext'), componentAnalysisMs: phaseMedian('componentAnalysis')
  }
}
