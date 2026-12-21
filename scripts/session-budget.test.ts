import { expect, test } from 'vitest'
import { assertEquivalent, checkSessionBudget, refreshPercentiles, sessionBudget } from '../bench/session-budget.mjs'

const limits = sessionBudget.limits

test('nearest-rank percentiles keep tail outliers in the population', () => {
  const samples = Array.from({ length: 30 }, (_, i) => 30 - i)
  expect(refreshPercentiles(samples)).toEqual({ refreshP50Ms: 15, refreshP95Ms: 29 })
  expect(() => refreshPercentiles([])).toThrow()
  expect(() => refreshPercentiles([1, NaN])).toThrow()
})

test('inclusive thresholds accept the exact boundary', () => {
  checkSessionBudget('boundary', limits, { heap: true })
})

for (const key of ['coldMs', 'refreshP50Ms', 'refreshP95Ms', 'peakRssMiB', 'heapGrowthMiB'] as const) {
  test(`${key} rejects overflow and missing or invalid measurements`, () => {
    for (const value of [limits[key] + 0.001, undefined, NaN, Infinity, -1]) {
      expect(() => checkSessionBudget('invalid', { ...limits, [key]: value }, { heap: true })).toThrow(key)
    }
  })
}

test('equal diagnostic counts cannot conceal changed evidence or leak its contents', () => {
  const before = { diagnostics: [{ code: 'rule', evidence: [{ message: 'old evidence' }] }] }
  const after = { diagnostics: [{ code: 'rule', evidence: [{ message: 'new evidence' }] }] }
  expect(() => assertEquivalent(after, before, 'refresh')).toThrow(/^refresh: changed diagnostics$/)
})
