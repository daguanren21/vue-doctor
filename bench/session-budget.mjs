import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import baseline from './doctor-run.baseline.json' with { type: 'json' }

export const sessionBudget = baseline.session

export function refreshPercentiles(samples) {
  assert(samples.length > 0 && samples.every(ms => Number.isFinite(ms) && ms >= 0), 'Invalid refresh samples')
  const sorted = samples.toSorted((a, b) => a - b)
  const rank = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { refreshP50Ms: rank(0.5), refreshP95Ms: rank(0.95) }
}

export function assertEquivalent(actual, expected, scenario) {
  // Do not print project content, paths or diagnostic messages in CI errors.
  for (const key of ['diagnostics', 'coverage', 'checks', 'skippedChecks', 'projectContext', 'domainCoverage', 'suppressionAudit']) {
    assert(isDeepStrictEqual(actual[key], expected[key]), `${scenario}: changed ${key}`)
  }
}

export async function measureRefreshes(session, cold) {
  const { refreshSamples } = sessionBudget
  assert(Number.isInteger(refreshSamples) && refreshSamples >= 20, 'P95 requires at least 20 refresh samples')
  const samples = []
  for (let i = 0; i < refreshSamples; i++) {
    const start = performance.now()
    session.invalidate([])
    const report = await session.run()
    samples.push(performance.now() - start)
    assertEquivalent(report, cold, `Refresh ${i + 1}`)
  }
  assert.equal(session.getStats().source.workerFallbacks, 0, 'Worker fallback invalidates this measurement')
  return { samples, ...refreshPercentiles(samples) }
}

export function checkSessionBudget(name, metrics, { heap = false } = {}) {
  const keys = ['coldMs', 'refreshP50Ms', 'refreshP95Ms', 'peakRssMiB']
  if (heap) keys.push('heapGrowthMiB')
  const failures = []
  for (const key of keys) {
    const value = metrics[key]
    const limit = sessionBudget.limits[key]
    if (!Number.isFinite(limit) || limit < 0 || !Number.isFinite(value) || value < 0 || value > limit) {
      failures.push(`${key}: ${value} (limit ${limit})`)
    }
  }
  if (failures.length) throw new Error(`${name} performance regression:\n${failures.join('\n')}`)
}
