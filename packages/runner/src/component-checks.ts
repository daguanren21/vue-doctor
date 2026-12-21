import { createHash } from 'node:crypto'
import { dedupeSkippedChecks, type PreparedComponentChecks } from './builtin-checks.js'
import type { Diagnostic, RuleSeveritySetting, SkippedCheck } from '@daguanren21/vue-doctor-core'
import {
  ContractNameIndex,
  createComponentLibraryCheckTargets,
  diagnoseComponentLibraryUsageResult,
  type ComponentUsageContractMatch,
  type DiagnoseComponentLibraryUsageOptions
} from '@daguanren21/vue-doctor-rule-pack-component-library'

type Options = DiagnoseComponentLibraryUsageOptions & { rules: Readonly<Record<string, RuleSeveritySetting>> }
type Targets = ReturnType<typeof createComponentLibraryCheckTargets>

interface FileChecks {
  version?: string
  rules: string
  locations: object[]
  contracts: string[]
  applicationId?: string
  diagnostics: Diagnostic[]
  supplied: readonly SkippedCheck[]
  targets: Targets['targets']
  gaps?: Map<string, SkippedCheck[]>
}

export interface ComponentCheckCache {
  files: WeakMap<object, FileChecks>
  sortedSkips?: WeakMap<SkippedCheck, { input: SkippedCheck[]; sorted: SkippedCheck[] }>
  hits: number
  misses: number
}

// A forwarded prop can depend on any sibling. Fingerprint the verified snapshot
// once per library, preserving Map insertion order (normalized-name precedence).
function contractKeys() {
  const libraries = new Map<ComponentUsageContractMatch['library'], Map<ComponentUsageContractMatch['contract'], string>>()
  return (match: ComponentUsageContractMatch) => {
    let keys = libraries.get(match.library)
    if (!keys) {
      keys = new Map()
      const components = match.contracts!.components
      const digest = createHash('sha256').update(JSON.stringify([match.library.package, components],
        (_, value) => value instanceof Map ? [...value] : value)).digest('hex')
      for (const contract of components.values()) {
        if (!keys.has(contract)) keys.set(contract, `${digest}:${keys.size}`)
      }
      libraries.set(match.library, keys)
    }
    return keys.get(match.contract)!
  }
}

/** Only runner-owned source snapshots enter this cache. Contextualization copies
 * the usage wrapper but preserves its immutable location object until eviction. */
export function checkComponents(
  options: Options,
  cache?: ComponentCheckCache
): { diagnostics: Diagnostic[]; checks: PreparedComponentChecks } {
  const index = new ContractNameIndex()
  if (!cache) {
    const { diagnostics, skippedChecks } = diagnoseComponentLibraryUsageResult(options, index)
    const checks = createComponentLibraryCheckTargets({ ...options, componentSkippedChecks: skippedChecks }, index)
    return { diagnostics, checks: { targets: checks.targets, skippedChecks: dedupeSkippedChecks(checks.skippedChecks) } }
  }
  const combined = createComponentLibraryCheckTargets({ matches: [], rules: options.rules }, index)
  const diagnostics: Diagnostic[] = []
  const byFile = new Map<string, ComponentUsageContractMatch[]>()
  for (const match of options.matches) {
    const file = match.usage.file
    const group = byFile.get(file)
    if (group) group.push(match)
    else byFile.set(file, [match])
  }
  const rules = JSON.stringify([...combined.targets.keys()])
  const key = contractKeys()
  const gaps = new Map<string, SkippedCheck[]>()
  for (const [file, matches] of byFile) {
    const { loc: first, applicationId } = matches[0]!.usage
    const version = options.vueVersions && Object.hasOwn(options.vueVersions, file) ? options.vueVersions[file] : options.vueVersion
    const cached = cache.files.get(first)
    let result: FileChecks
    if (cached && cached.version === version && cached.applicationId === applicationId
      && cached.rules === rules && cached.locations.length === matches.length
      && matches.every((match, i) => cached.locations[i] === match.usage.loc && cached.contracts[i] === key(match))) {
      cache.hits++
      result = cached
    } else {
      cache.misses++
      const input = { matches, vueVersion: version, rules: options.rules }
      const component = diagnoseComponentLibraryUsageResult(input, index)
      const { targets, skippedChecks } = createComponentLibraryCheckTargets({ ...input, componentSkippedChecks: component.skippedChecks }, index)
      // Coverage counts files, not individual bindings. Keep at most one
      // checked and one blocked target per rule, but retain every skip.
      const supplied: SkippedCheck[] = []
      let fileGaps: Map<string, SkippedCheck[]> | undefined
      if (skippedChecks.size) {
        const original = component.skippedChecks.length ? new Set(component.skippedChecks) : undefined
        for (const skip of dedupeSkippedChecks(skippedChecks)) {
          if (original?.has(skip)) {
            supplied.push(skip)
            continue
          }
          fileGaps ??= new Map()
          const group = fileGaps.get(skip.ruleCode)
          if (group) group.push(skip)
          else fileGaps.set(skip.ruleCode, [skip])
        }
      }
      for (const [code, bucket] of targets) {
        if (!bucket.length) {
          targets.delete(code)
          continue
        }
        if (bucket.length === 1) continue
        const checked = bucket.find(target => target.checked)
        const blocked = bucket.find(target => target.skip)
        const summary = checked ? [checked] : []
        if (blocked) summary.push(blocked)
        targets.set(code, summary)
      }
      result = {
        version, rules, applicationId, locations: matches.map(match => match.usage.loc), contracts: matches.map(key),
        diagnostics: component.diagnostics, supplied, targets, gaps: fileGaps
      }
      cache.files.set(first, result)
    }
    for (const diagnostic of result.diagnostics) diagnostics.push(diagnostic)
    for (const skip of result.supplied) if (combined.targets.has(skip.ruleCode)) combined.skippedChecks.add(skip)
    for (const [code, bucket] of result.targets) {
      const dest = combined.targets.get(code)!
      for (const target of bucket) dest.push(target)
    }
    if (!result.gaps) continue
    for (const [code, skips] of result.gaps) {
      let group = gaps.get(code)
      if (!group) {
        group = []
        gaps.set(code, group)
      }
      for (const skip of skips) group.push(skip)
    }
  }
  // Supplied gaps precede synthesized gaps in catalog order, just as in a cold batch.
  for (const code of combined.targets.keys()) {
    for (const skip of gaps.get(code) ?? []) combined.skippedChecks.add(skip)
  }
  return { diagnostics, checks: combined }
}
