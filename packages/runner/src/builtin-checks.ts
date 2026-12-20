import {
  createComponentLibraryCheckTargets,
  type ComponentUsageContractMatch
} from '@daguanren21/vue-doctor-rule-pack-component-library'
import { componentLibraryRuleDefinitions } from '@daguanren21/vue-doctor-rule-pack-component-library/rules'
import { vueRuleDefinitions } from '@daguanren21/vue-doctor-rule-pack-vue/rules'
import type { SourceBlockKind, SourceBlockResult, VueSourceUsageReport } from '@daguanren21/vue-doctor-source'
import {
  isDoctorRuleApplicable,
  isDoctorRuleEnabled,
  resolveVueVersion,
  type DoctorRuleCheck,
  type DoctorRuleDefinition,
  type RuleSeveritySetting,
  type SkippedCheck
} from '@daguanren21/vue-doctor-core'

export interface CreateBuiltinDoctorChecksOptions {
  source: VueSourceUsageReport
  matches: readonly ComponentUsageContractMatch[]
  rules: Readonly<Record<string, RuleSeveritySetting>>
  /** Root-project fallback when a file has no explicit package-scoped version entry. */
  vueVersion?: string
  /** Own entries, including `undefined`, override the root-project fallback. */
  vueVersions?: Readonly<Record<string, string | undefined>>
  componentSkippedChecks?: readonly SkippedCheck[]
}

export interface BuiltinDoctorChecksResult {
  checks: DoctorRuleCheck[]
  /** Enabled built-in skips, including source/version skips synthesized by this helper. */
  skippedChecks: SkippedCheck[]
}

interface CheckTarget {
  file: string
  checked: boolean
  skip?: SkippedCheck
}

interface VueCheckFile {
  file: string
  blocks: Partial<Record<SourceBlockKind, SourceBlockResult>>
  version: string | undefined
  count: { checked?: DoctorRuleDefinition; blocked?: DoctorRuleDefinition }
}

interface VueCoverage {
  checked: number
  blocked: number
  gaps: Array<{ file: string; reason: SkippedCheck['reason']; messages: string[] }>
}

type VersionStatus = 'applicable' | 'inapplicable' | 'missing' | 'unsupported'

const UNKNOWN_VUE_VERSION_REASON = 'Vue version evidence is unavailable for an applicable source target.'

export interface PreparedComponentChecks {
  targets: ReturnType<typeof createComponentLibraryCheckTargets>['targets']
  skippedChecks: Iterable<SkippedCheck>
}

export function createBuiltinDoctorChecks(
  options: CreateBuiltinDoctorChecksOptions,
  prepared?: PreparedComponentChecks
): BuiltinDoctorChecksResult {
  const skippedChecks: SkippedCheck[] = []
  const checks: DoctorRuleCheck[] = []

  const coverageByRequirements = new Map<string, VueCoverage>()
  let files: VueCheckFile[] | undefined
  for (const rule of vueRuleDefinitions) {
    if (!isDoctorRuleEnabled(rule, options.rules)) {
      checks.push({ ruleCode: rule.code, rulePack: 'vue', status: 'disabled' })
      continue
    }

    // Keep block order in the key: it also determines the order of failure evidence.
    const vue = rule.applicability?.vue
    const key = JSON.stringify([
      rule.requires?.sourceBlocks, rule.requires?.allSourceBlocks,
      rule.requires?.vueVersion, vue?.only, vue?.minimumMinor
    ])
    let coverage = coverageByRequirements.get(key)
    if (!coverage) {
      files ??= indexVueFiles(options)
      coverage = collectVueCoverage(rule, files)
      coverageByRequirements.set(key, coverage)
    }
    checks.push(summarizeCoverage(rule.code, 'vue', coverage.checked, coverage.blocked, coverage.gaps[0]?.messages[0]))
    for (const { file, reason, messages } of coverage.gaps) {
      skippedChecks.push({
        ruleCode: rule.code,
        required: true,
        reason,
        file,
        evidence: messages.map((message) => ({ kind: 'source-coverage', file, message }))
      })
    }
  }

  const component = prepared ?? createComponentLibraryCheckTargets(options)
  for (const rule of componentLibraryRuleDefinitions) {
    const targets = component.targets.get(rule.code)
    checks.push(targets
      ? aggregateComponentTargets(rule.code, targets)
      : { ruleCode: rule.code, rulePack: 'component-library', status: 'disabled' })
  }
  // Prepared component skips are already unique per file. Vue and component
  // rules have disjoint codes, so only the Vue portion needs deduplication.
  const unique = dedupeSkippedChecks(skippedChecks)
  const componentSkips = prepared ? component.skippedChecks : dedupeSkippedChecks(component.skippedChecks)
  for (const skip of componentSkips) unique.push(skip)
  return { checks, skippedChecks: unique }
}

function indexVueFiles(options: CreateBuiltinDoctorChecksOptions): VueCheckFile[] {
  // Share counters for duplicate paths without allocating two path sets per rule group.
  const counts = new Map<string, VueCheckFile['count']>()
  return options.source.fileResults.map((result) => {
    const blocks: VueCheckFile['blocks'] = {}
    for (const block of result.blocks) blocks[block.kind] = block
    let count = counts.get(result.file)
    if (!count) {
      count = {}
      counts.set(result.file, count)
    }
    return { file: result.file, blocks, version: resolveTargetVueVersion(result.file, options), count }
  })
}

function collectVueCoverage(rule: DoctorRuleDefinition, files: readonly VueCheckFile[]): VueCoverage {
  const primary = rule.requires?.sourceBlocks ?? []
  const additional = rule.requires?.allSourceBlocks ?? []
  const versions = hasVueApplicabilityConstraint(rule) || rule.requires?.vueVersion === 'known'
    ? new Map<string | undefined, VersionStatus>()
    : undefined
  let checked = 0
  let blocked = 0
  const gaps: VueCoverage['gaps'] = []

  for (const { file, blocks, version, count } of files) {
    let available = false
    let failures: string[] | undefined
    for (const kind of primary) {
      const block = blocks[kind]
      if (block?.status === 'available') available = true
      if (block?.status === 'failed') {
        failures ??= []
        failures.push(blockFailure(block))
      }
    }
    if (!available && !failures) continue

    // Absent companions have no target; failed companions must remain auditable.
    let absent = false
    for (const kind of additional) {
      const block = blocks[kind]
      if (!block || block.status === 'absent') {
        absent = true
        break
      }
      if (block.status === 'failed') {
        available = false
        failures ??= []
        failures.push(blockFailure(block))
      }
    }
    if (absent) continue

    let status = versions?.get(version)
    if (versions && !status) {
      status = resolveVersionStatus(rule, version)
      versions.set(version, status)
    }
    status ??= 'applicable'
    if (status === 'inapplicable') continue
    if (available && status === 'applicable' && count.checked !== rule) {
      count.checked = rule
      checked++
    }
    if (!failures && status === 'applicable') continue

    if (count.blocked !== rule) {
      count.blocked = rule
      blocked++
    }
    const messages = failures ?? []
    if (status !== 'applicable') {
      messages.push(status === 'unsupported'
        ? 'The resolved Vue version is outside Vue Doctor\'s supported Vue 2.7 / Vue 3 runtime range.'
        : UNKNOWN_VUE_VERSION_REASON)
    }
    gaps.push({
      file,
      reason: failures ? 'parse-failed' : status === 'unsupported' ? 'unsupported-framework' : 'missing-capability',
      messages
    })
  }
  return { checked, blocked, gaps }
}

function blockFailure(block: SourceBlockResult): string {
  return `${block.kind} block: ${block.message || 'parse failed'}`
}

function resolveTargetVueVersion(
  file: string,
  options: CreateBuiltinDoctorChecksOptions
): string | undefined {
  return options.vueVersions && Object.prototype.hasOwnProperty.call(options.vueVersions, file)
    ? options.vueVersions[file]
    : options.vueVersion
}

function hasVueApplicabilityConstraint(rule: DoctorRuleDefinition): boolean {
  const vue = rule.applicability?.vue
  return vue?.only !== undefined || vue?.minimumMinor !== undefined
}

function resolveVersionStatus(rule: DoctorRuleDefinition, version: string | undefined): VersionStatus {
  const resolved = resolveVueVersion(version)
  if (!resolved) return 'missing'
  if (!isDoctorRuleApplicable(rule, { vueVersion: version, assumeLatestVueVersion: false })) {
    return 'inapplicable'
  }
  return resolved.major === 3 || (resolved.major === 2 && resolved.minor >= 7)
    ? 'applicable'
    : 'unsupported'
}

function aggregateComponentTargets(ruleCode: string, targets: readonly CheckTarget[]): DoctorRuleCheck {
  const checked = new Set<string>()
  const blocked = new Set<string>()
  let firstSkip: SkippedCheck | undefined
  for (const target of targets) {
    if (target.checked) checked.add(target.file)
    if (target.skip) {
      blocked.add(target.file)
      firstSkip ??= target.skip
    }
  }
  return summarizeCoverage(ruleCode, 'component-library', checked.size, blocked.size, firstSkip?.evidence[0]?.message)
}

function summarizeCoverage(
  ruleCode: string,
  rulePack: 'vue' | 'component-library',
  checked: number,
  blocked: number,
  firstFailure: string | undefined
): DoctorRuleCheck {
  if (checked === 0 && blocked === 0) {
    return {
      ruleCode,
      rulePack,
      status: 'not-applicable',
      reason: 'No applicable source target was found.'
    }
  }

  if (checked > 0 && blocked > 0) {
    return {
      ruleCode,
      rulePack,
      status: 'partial',
      files: checked,
      reason: `${checked} file(s) checked; ${blocked} applicable file(s) lacked required evidence.`
    }
  }
  if (checked > 0) {
    return { ruleCode, rulePack, status: 'checked', files: checked }
  }

  return {
    ruleCode,
    rulePack,
    status: 'unavailable',
    reason: firstFailure ?? 'Required evidence was unavailable.'
  }
}

export function dedupeSkippedChecks(skippedChecks: Iterable<SkippedCheck>): SkippedCheck[] {
  const seen = new Set<string>()
  const unique: SkippedCheck[] = []
  for (const skip of skippedChecks) {
    let key = `${skip.ruleCode}:${skip.reason}:${skip.file ?? ''}:`
    for (let i = 0; i < skip.evidence.length; i++) {
      const item = skip.evidence[i]!
      if (i) key += '|'
      key += `${item.kind}:${item.file ?? ''}:${item.line ?? ''}:${item.column ?? ''}:${item.message}`
    }
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(skip)
  }
  return unique
}
