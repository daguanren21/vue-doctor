import {
  isDoctorRuleEnabled,
  type RuleSeveritySetting,
  type SkippedCheck
} from '@daguanren21/vue-doctor-core'
import {
  classifyComponentPropSupport,
  getDimensionGapReason,
  ContractNameIndex,
  hasUnresolvedRequiredPropSpread,
  isComponentEventListener,
  isDirectiveCompanionAttribute,
  resolveComponentVueMajor
} from './events.js'
import { componentLibraryRuleDefinitions } from './rules.js'
import type { ComponentUsageContractMatch, DiagnoseComponentLibraryUsageOptions } from './types.js'

type ComponentRuleCode = typeof componentLibraryRuleDefinitions[number]['code']

interface ComponentCheckOptions extends Pick<DiagnoseComponentLibraryUsageOptions, 'vueVersion' | 'vueVersions'> {
  matches: readonly ComponentUsageContractMatch[]
  rules: Readonly<Record<string, RuleSeveritySetting>>
  componentSkippedChecks?: readonly SkippedCheck[]
}

interface ComponentCheckTarget {
  file: string
  checked: boolean
  skip?: SkippedCheck
}

/** Enabled rules have a bucket even when no binding applies. Disabled rules have none. */
export function createComponentLibraryCheckTargets(options: ComponentCheckOptions, index = new ContractNameIndex()) {
  const targets = new Map<string, ComponentCheckTarget[]>()
  for (const rule of componentLibraryRuleDefinitions) {
    if (isDoctorRuleEnabled(rule, options.rules)) targets.set(rule.code, [])
  }

  const skippedChecks = new Set<SkippedCheck>()
  // Most rules have no skips. Index only affected rules and files, without
  // copying the full path into a lookup string for every template binding.
  let skipsByRule: Map<string, Map<string, Map<number, SkippedCheck>>> | undefined
  for (const skip of options.componentSkippedChecks ?? []) {
    if (!targets.has(skip.ruleCode)) continue
    skippedChecks.add(skip)
    for (const evidence of skip.evidence) {
      if (skip.file === undefined || evidence.file !== skip.file || evidence.line === undefined) continue
      skipsByRule ??= new Map()
      let files = skipsByRule.get(skip.ruleCode)
      if (!files) {
        files = new Map()
        skipsByRule.set(skip.ruleCode, files)
      }
      let lines = files.get(skip.file)
      if (!lines) {
        lines = new Map()
        files.set(skip.file, lines)
      }
      if (!lines.has(evidence.line)) lines.set(evidence.line, skip)
    }
  }

  function add(code: ComponentRuleCode, file: string, line: number, gap?: SkippedCheck): void {
    const bucket = targets.get(code)
    if (!bucket) return
    const skip = gap ?? skipsByRule?.get(code)?.get(file)?.get(line)
    bucket.push(skip ? { file, checked: false, skip } : { file, checked: true })
  }

  for (const match of options.matches) {
    const { usage, contract } = match
    const { file } = usage
    const vueMajor = resolveComponentVueMajor(options, file)
    for (const model of usage.models) {
      add('component-model-unsupported', file, model.loc.line)
    }
    for (const prop of usage.props) {
      if (isDirectiveCompanionAttribute(usage, prop.name)) continue
      const { line } = prop.loc
      if (targets.has('component-prop-unsupported')) {
        const support = classifyComponentPropSupport(contract, prop.name, match.contracts, undefined, index)
        add('component-prop-unsupported', file, line, support === 'unknown'
          ? createPropCapabilitySkip(match, 'component-prop-unsupported', line)
          : undefined)
      }
      add('component-attribute-unverified', file, line)
      if (targets.has('component-prop-type-mismatch') && index.get(contract.props.entries, prop.name)) {
        add('component-prop-type-mismatch', file, line, contract.props.knowledge === 'known'
          ? undefined
          : createPropCapabilitySkip(match, 'component-prop-type-mismatch', line))
      }
    }

    for (const spread of usage.propSpreads) {
      if (contract.props.acceptance === 'open' || contract.fallthrough.attributes === 'open') continue
      const { line } = spread.loc
      if (targets.has('component-prop-unsupported')) {
        add('component-prop-unsupported', file, line, createPropCapabilitySkip(
          match, 'component-prop-unsupported', line,
          'A dynamic v-bind object may contain prop names that static source evidence cannot enumerate.'
        ))
      }
      const closed = contract.props.knowledge === 'known'
        && contract.props.acceptance === 'closed'
        && contract.props.issues.length === 0
        && contract.fallthrough.attributes === 'closed'
      if (targets.has('component-attribute-unverified') && !closed) {
        add('component-attribute-unverified', file, line, createPropCapabilitySkip(
          match, 'component-attribute-unverified', line,
          'A dynamic v-bind object may contain attribute names that static source evidence cannot enumerate.'
        ))
      }
    }

    if (targets.has('component-prop-required-missing')) {
      const unresolvedSpread = hasUnresolvedRequiredPropSpread(match, vueMajor)
      const skip = contract.props.knowledge !== 'known' || unresolvedSpread
        ? createPropCapabilitySkip(
            match, 'component-prop-required-missing',
            unresolvedSpread ? usage.propSpreads[0]!.loc.line : usage.loc.line,
            unresolvedSpread
              ? 'A dynamic v-bind object prevents static proof that every required prop is present.'
              : undefined
          )
        : undefined
      add('component-prop-required-missing', file, usage.loc.line, skip)
    }
    for (const slot of usage.slots) {
      add('component-slot-unsupported', file, slot.loc.line)
    }
    for (const event of usage.events) {
      if (!isComponentEventListener(event, vueMajor)) continue
      add('component-event-unsupported', file, event.loc.line)
      if (targets.has('component-event-payload-changed') && index.get(contract.events.entries, event.name)) {
        add('component-event-payload-changed', file, event.loc.line)
      }
    }
  }

  // Retain supplied evidence first, then append synthesized gaps in catalog order.
  for (const bucket of targets.values()) {
    for (const target of bucket) {
      if (target.skip) skippedChecks.add(target.skip)
    }
  }
  return { targets, skippedChecks }
}

function createPropCapabilitySkip(
  match: ComponentUsageContractMatch,
  ruleCode: ComponentRuleCode,
  line: number,
  sourceMessage?: string
): SkippedCheck {
  return {
    ruleCode,
    required: true,
    reason: getDimensionGapReason(match.contract.props),
    file: match.usage.file,
    package: match.library.package,
    evidence: [
      {
        kind: 'source-component-usage',
        file: match.usage.file,
        line,
        message: sourceMessage ?? `Template uses <${match.usage.tag}>.`
      },
      {
        kind: 'component-contract',
        file: match.contract.sources[0]?.path ?? match.library.package.packageJsonPath,
        message: 'Installed component contract props evidence is incomplete for this check.'
      }
    ]
  }
}
