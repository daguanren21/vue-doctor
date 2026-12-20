import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDoctorAnalysisSession } from '../packages/vue-doctor/dist/index.mjs'
import { checkSessionBudget, measureRefreshes } from './session-budget.mjs'

// Never use a developer checkout as the fixture for edit or teardown tests.
const target = process.env.VUE_DOCTOR_BENCH_ROOT
assert(target?.trim(), 'Set VUE_DOCTOR_BENCH_ROOT to a local project containing src/')
const root = resolve(target)
const temp = await mkdtemp(join(tmpdir(), 'vue-doctor-target-'))
let session
try {
  process.env.VUE_DOCTOR_CACHE_DIR = join(temp, 'cache')
  delete process.env.VUE_DOCTOR_DISABLE_CACHE
  const configFile = join(temp, 'controlled.mjs')
  await writeFile(configFile, 'export default { gitAttribution: false, eslint: { mode: "off" } }\n')
  session = createDoctorAnalysisSession({ root, scope: 'src', configFile })
  const start = performance.now()
  const cold = await session.run()
  const coldMs = performance.now() - start
  const files = cold.coverage.source.scannedFileCount
  assert(files > 0 && session.getStats().source.parseCount > 0, 'No source files analyzed on the cold run')
  const { samples, refreshP50Ms, refreshP95Ms } = await measureRefreshes(session, cold)
  const metrics = {
    benchmark: 'target-session', files, diagnostics: cold.diagnostics.length,
    coldMs, samples: samples.length, refreshP50Ms, refreshP95Ms,
    peakRssMiB: process.resourceUsage().maxRSS / 1024
  }
  console.log(JSON.stringify(metrics))
  checkSessionBudget(metrics.benchmark, metrics)
} finally {
  try { await session?.close() } finally { await rm(temp, { recursive: true, force: true }) }
}
