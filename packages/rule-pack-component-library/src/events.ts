import type {
  AttributeForwardTarget,
  ComponentContract,
  ComponentContractMap,
  ComponentLibraryEvidence,
  ContractDimension,
  EventContract,
  EventSignature,
  PropContract,
  PropTypeDescriptor
} from '@daguanren21/vue-doctor-component-library'
import { resolveVueVersion } from '@daguanren21/vue-doctor-core'
import type { StaticValue, VueEventUsage, VueModelUsage, VuePropUsage, VueSlotUsage } from '@daguanren21/vue-doctor-source'
import type {
  ComponentLibraryUsageDiagnostic,
  ComponentLibraryUsageResult,
  ComponentUsageContractMatch,
  DiagnoseComponentLibraryUsageOptions
} from './types.js'
import { getComponentLibraryRuleDefaultSeverity } from './rules.js'

export function resolveComponentVueMajor(
  options: Pick<DiagnoseComponentLibraryUsageOptions, 'vueVersion' | 'vueVersions'>,
  file: string
): number | undefined {
  const version = options.vueVersions && Object.prototype.hasOwnProperty.call(options.vueVersions, file)
    ? options.vueVersions[file]
    : options.vueVersion
  return resolveVueVersion(version)?.major
}

export function diagnoseComponentLibraryUsage(
  options: DiagnoseComponentLibraryUsageOptions
): ComponentLibraryUsageDiagnostic[] {
  return diagnoseComponentLibraryUsageResult(options).diagnostics
}

export function diagnoseComponentLibraryUsageResult(
  options: DiagnoseComponentLibraryUsageOptions,
  index = new ContractNameIndex()
): ComponentLibraryUsageResult {
  const diagnostics: ComponentLibraryUsageDiagnostic[] = []
  const skippedChecks: ComponentLibraryUsageResult['skippedChecks'] = []

  for (const match of options.matches) {
    const { contract, usage } = match
    const vueMajor = resolveComponentVueMajor(options, usage.file)

    for (const model of usage.models) {
      const names = getModelContractNames(model, contract, vueMajor)
      const support = names ? classifyComponentEventSupport(contract, names.eventName, index) : 'unknown'
      if (support === 'unsupported' && names) {
        diagnostics.push(createUnsupportedModelDiagnostic(match, model, names))
      } else if (support === 'unknown') {
        skippedChecks.push(createContractSkip(
          match,
          'component-model-unsupported',
          model.loc.line,
          'source-model-binding',
          `Installed contract evidence does not prove whether ${formatModelName(model)} is supported.`,
          names ? getDimensionGapReason(contract.events) : 'missing-capability'
        ))
      }
    }

    for (const prop of usage.props) {
      if (isDirectiveCompanionAttribute(usage, prop.name)) {
        continue
      }
      const support = classifyComponentPropSupport(contract, prop.name, match.contracts, undefined, index)
      if (support === 'unsupported') {
        diagnostics.push(createUnsupportedPropDiagnostic(match, prop))
        continue
      }
      if (support === 'unknown') {
        diagnostics.push(createUnverifiedAttributeDiagnostic(match, prop))
        continue
      }
      if (support === 'declared') {
        const propContract = index.get(contract.props.entries, prop.name)
        if (!propContract) continue
        const compatibility = contract.props.knowledge === 'known' && contract.props.issues.length === 0
          ? classifyPropTypeCompatibility(prop, propContract)
          : 'unknown'
        if (compatibility === 'incompatible') {
          diagnostics.push(createInvalidPropTypeDiagnostic(match, prop, propContract))
        } else if (compatibility === 'unknown') {
          skippedChecks.push(createContractSkip(
            match,
            'component-prop-type-mismatch',
            prop.loc.line,
            'source-prop-binding',
            `The source value and installed contract do not determine type compatibility for prop "${prop.name}".`,
            getDimensionGapReason(contract.props)
          ))
        }
      }
    }

    if (contract.props.knowledge === 'known') {
      let skippedRequiredModel = false
      for (const propContract of contract.props.entries.values()) {
        if (!isMissingRequiredProp(propContract, usage, contract, vueMajor)) {
          continue
        }
        if (usage.models.some(model => !getModelContractNames(model, contract, vueMajor))) {
          if (!skippedRequiredModel) {
            skippedChecks.push(createContractSkip(
              match,
              'component-prop-required-missing',
              usage.loc.line,
              'source-model-binding',
              'The consuming Vue version or installed model prop mapping is unresolved.',
              'missing-capability'
            ))
            skippedRequiredModel = true
          }
          continue
        }
        if (usage.propSpreads.length > 0) continue
        diagnostics.push(createMissingRequiredPropDiagnostic(match, propContract))
      }
    }

    for (const slot of usage.slots) {
      const support = classifyComponentSlotSupport(contract, slot.name, index)
      if (support === 'unsupported') {
        diagnostics.push(createUnsupportedSlotDiagnostic(match, slot))
      } else if (support === 'unknown') {
        skippedChecks.push(createContractSkip(
          match,
          'component-slot-unsupported',
          slot.loc.line,
          'source-slot-template',
          `Installed contract evidence does not prove whether slot "${slot.name}" is supported.`,
          getDimensionGapReason(contract.slots)
        ))
      }
    }

    for (const event of usage.events) {
      if (!isComponentEventListener(event, vueMajor)) continue
      const support = classifyComponentEventSupport(contract, event.name, index)
      if (support === 'unsupported') {
        diagnostics.push(createUnsupportedEventDiagnostic(match, event.name))
        continue
      }
      if (support === 'unknown') {
        skippedChecks.push(createContractSkip(
          match,
          'component-event-unsupported',
          event.loc.line,
          'source-event-listener',
          `Installed contract evidence does not prove whether event "${event.name}" is supported.`,
          getDimensionGapReason(contract.events)
        ))
        continue
      }
      if (support !== 'declared') continue

      const eventContract = index.get(contract.events.entries, event.name)
      if (!eventContract) continue
      const payload = classifyEventPayloadCompatibility(event, contract.events, eventContract)
      if (payload === 'incompatible') {
        diagnostics.push(createEventPayloadChangedDiagnostic(match, event, eventContract))
      } else if (payload === 'unknown') {
        skippedChecks.push(createContractSkip(
          match,
          'component-event-payload-changed',
          event.loc.line,
          'source-event-listener',
          `The handler or payload signature for event "${event.name}" could not be resolved.`,
          event.handler ? getDimensionGapReason(contract.events) : 'missing-capability'
        ))
      }
    }
  }

  return { diagnostics, skippedChecks }
}

/** Vue 2 `.native` listeners attach to the root DOM node, not to component emits. */
export function isComponentEventListener(event: VueEventUsage, vueMajor: number | undefined): boolean {
  return vueMajor !== 2 || !event.modifiers.includes('native')
}

export function hasUnresolvedRequiredPropSpread(
  match: ComponentUsageContractMatch,
  vueMajor: number | undefined
): boolean {
  const { usage, contract } = match
  return usage.propSpreads.length > 0
    && [...contract.props.entries.values()].some((prop) => isMissingRequiredProp(prop, usage, contract, vueMajor))
}

export function isDirectiveCompanionAttribute(
  usage: ComponentUsageContractMatch['usage'],
  propName: string
): boolean {
  return propName.startsWith('element-loading-')
    && usage.directives.some((directive) => directive.name === 'loading')
}

function createUnsupportedModelDiagnostic(
  match: ComponentUsageContractMatch,
  model: VueModelUsage,
  names: ModelContractNames
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)
  const modelName = formatModelName(model)
  const { propName, eventName } = names

  return {
    code: 'component-model-unsupported',
    severity: getComponentLibraryRuleDefaultSeverity('component-model-unsupported'),
    message: `${usage.componentName} from ${packageName}@${version} does not declare ${modelName}.`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-model-binding',
        file: usage.file,
        line: model.loc.line,
        message: `Template uses ${modelName}.`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: `The model maps to prop "${propName}" and event "${eventName}"; installed evidence does not support that event.`
      }
    ],
    fixes: [
      {
        title: 'Use v-model or a model argument declared by the installed component version.'
      }
    ],
    confidence: 'high'
  }
}

function classifyComponentEventSupport(
  contract: ComponentContract,
  eventName: string,
  index: ContractNameIndex
): ComponentPropSupport {
  if (index.get(contract.events.entries, eventName)) {
    return 'declared'
  }
  if (contract.events.acceptance === 'open' || contract.fallthrough.listeners === 'open') {
    return 'accepted'
  }
  if (
    contract.events.knowledge !== 'known'
    || contract.events.acceptance !== 'closed'
    || contract.fallthrough.listeners !== 'closed'
    || contract.events.issues.length > 0
  ) {
    return 'unknown'
  }
  return 'unsupported'
}

interface ModelContractNames {
  propName: string
  eventName: string
}

function getModelContractNames(
  model: VueModelUsage,
  contract: ComponentContract,
  vueMajor: number | undefined
): ModelContractNames | undefined {
  if (vueMajor === 2) {
    return !model.argument && contract.vue2Model
      ? { propName: contract.vue2Model.prop, eventName: contract.vue2Model.event }
      : undefined
  }
  if (vueMajor !== 3) return undefined
  return model.argument
    ? { propName: model.argument, eventName: `update:${model.argument}` }
    : { propName: 'model-value', eventName: 'update:modelValue' }
}

function formatModelName(model: VueModelUsage): string {
  return model.argument ? `v-model:${model.argument}` : 'v-model'
}

function createUnsupportedPropDiagnostic(
  match: ComponentUsageContractMatch,
  prop: VuePropUsage
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)

  return {
    code: 'component-prop-unsupported',
    severity: getComponentLibraryRuleDefaultSeverity('component-prop-unsupported'),
    message: `${usage.componentName} from ${packageName}@${version} does not declare prop "${prop.name}".`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-prop-binding',
        file: usage.file,
        line: prop.loc.line,
        message: `Template passes prop "${prop.name}".`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: 'Installed component metadata does not declare this prop.'
      }
    ],
    fixes: [
      {
        title: `Remove "${prop.name}" or use a prop declared by the installed component version.`
      }
    ],
    confidence: 'high'
  }
}

export type ComponentPropSupport = 'declared' | 'accepted' | 'unsupported' | 'unknown'

export function classifyComponentPropSupport(
  contract: ComponentContract,
  propName: string,
  contracts?: ComponentContractMap,
  visited?: Set<ComponentContract>,
  index?: ContractNameIndex
): ComponentPropSupport {
  if (isUniversalProp(propName) || getNamedContract(contract.props.entries, propName, index)) {
    return 'declared'
  }
  if (contract.props.acceptance === 'open') {
    return 'accepted'
  }

  if (visited?.has(contract)) {
    return 'unknown'
  }
  const targets = contract.fallthrough.attributeTargets
  if (targets?.length) {
    const nextVisited = new Set(visited).add(contract)
    return combineForwardTargetSupport(targets.map((target) => (
      classifyForwardTargetSupport(target, propName, contracts, nextVisited, index)
    )))
  }

  if (contract.fallthrough.attributes === 'open') {
    return 'accepted'
  }
  if (contract.props.knowledge !== 'known') {
    return 'unknown'
  }
  if (contract.props.acceptance === 'closed' && contract.fallthrough.attributes === 'closed') {
    return 'unsupported'
  }

  return 'unknown'
}

function classifyForwardTargetSupport(
  target: AttributeForwardTarget,
  propName: string,
  contracts: ComponentContractMap | undefined,
  visited: Set<ComponentContract>,
  index?: ContractNameIndex
): ComponentPropSupport {
  const normalized = normalizeContractName(propName)
  if (target.excludedAttributes?.some((name) => normalizeContractName(name) === normalized)) {
    return 'unsupported'
  }
  if (target.kind === 'element') {
    if (!target.supportedAttributes) {
      return 'unknown'
    }
    return target.supportedAttributes.some((name) => normalizeContractName(name) === normalized)
      ? 'accepted'
      : 'unsupported'
  }

  const child = contracts?.components.get(target.name)
  return child
    ? classifyComponentPropSupport(child, propName, contracts, visited, index)
    : 'unknown'
}

function combineForwardTargetSupport(
  results: ComponentPropSupport[]
): ComponentPropSupport {
  if (results.some((result) => result === 'declared' || result === 'accepted')) {
    return 'accepted'
  }
  if (results.some((result) => result === 'unknown')) {
    return 'unknown'
  }
  return 'unsupported'
}

function createUnverifiedAttributeDiagnostic(
  match: ComponentUsageContractMatch,
  prop: VuePropUsage
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)
  const runtimeFile = match.contract.fallthrough.attributeTargets?.[0]?.file

  return {
    code: 'component-attribute-unverified',
    severity: getComponentLibraryRuleDefaultSeverity('component-attribute-unverified'),
    message: `${usage.componentName} from ${packageName}@${version} does not declare attribute "${prop.name}", and its runtime forwarding target could not be fully verified.`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-prop-binding',
        file: usage.file,
        line: prop.loc.line,
        message: `Template passes attribute "${prop.name}".`
      },
      {
        kind: 'component-contract',
        file: runtimeFile ?? getContractFile(match),
        message: runtimeFile
          ? 'Installed runtime forwards this attribute, but the receiving target could not be proven to support it.'
          : 'Installed component evidence does not prove whether this attribute is accepted or rejected.'
      }
    ],
    fixes: [{
      title: `Confirm that the installed component forwards or declares "${prop.name}".`
    }],
    confidence: 'low'
  }
}

function createUnsupportedSlotDiagnostic(
  match: ComponentUsageContractMatch,
  slot: VueSlotUsage
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)

  return {
    code: 'component-slot-unsupported',
    severity: getComponentLibraryRuleDefaultSeverity('component-slot-unsupported'),
    message: `${usage.componentName} from ${packageName}@${version} does not declare slot "${slot.name}".`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-slot-template',
        file: usage.file,
        line: slot.loc.line,
        message: `Template provides slot "${slot.name}".`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: 'Installed component metadata does not declare this slot.'
      }
    ],
    fixes: [
      {
        title: `Remove slot "${slot.name}" or use a slot declared by the installed component version.`
      }
    ],
    confidence: 'high'
  }
}

function classifyComponentSlotSupport(
  contract: ComponentContract,
  slotName: string,
  index: ContractNameIndex
): ComponentPropSupport {
  if (index.get(contract.slots.entries, slotName)) return 'declared'
  if (contract.slots.acceptance === 'open') return 'accepted'
  return contract.slots.knowledge === 'known'
    && contract.slots.acceptance === 'closed'
    && contract.slots.issues.length === 0
    ? 'unsupported'
    : 'unknown'
}

function createContractSkip(
  match: ComponentUsageContractMatch,
  ruleCode: string,
  line: number,
  sourceKind: string,
  message: string,
  reason: ComponentLibraryUsageResult['skippedChecks'][number]['reason']
): ComponentLibraryUsageResult['skippedChecks'][number] {
  return {
    ruleCode,
    required: true,
    reason,
    file: match.usage.file,
    package: match.library.package,
    evidence: [
      { kind: sourceKind, file: match.usage.file, line, message },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: 'Installed component contract evidence is incomplete for this check.'
      }
    ]
  }
}

export function getDimensionGapReason(
  dimension: Pick<ContractDimension<unknown>, 'knowledge' | 'issues'>
): 'missing-capability' | 'partial-contract' {
  return dimension.knowledge === 'partial' || dimension.issues.length > 0
    ? 'partial-contract'
    : 'missing-capability'
}

/** One immutable contract snapshot. Exact names win; normalized ties keep insertion order. */
export class ContractNameIndex {
  readonly #names = new WeakMap<object, Map<string, string>>()

  get<T>(entries: ReadonlyMap<string, T>, name: string): T | undefined {
    return getNamedContract(entries, name, this)
  }

  resolve(entries: ReadonlyMap<string, unknown>, normalized: string): string | undefined {
    let names = this.#names.get(entries)
    if (!names) {
      names = new Map()
      for (const key of entries.keys()) {
        const alias = normalizeContractName(key)
        if (!names.has(alias)) names.set(alias, key)
      }
      this.#names.set(entries, names)
    }
    return names.get(normalized)
  }
}

function getNamedContract<T>(entries: ReadonlyMap<string, T>, name: string, index?: ContractNameIndex): T | undefined {
  if (!entries.size) return undefined
  const exact = entries.get(name)
  if (exact !== undefined) return exact

  const normalized = normalizeContractName(name)
  if (index) {
    const key = index.resolve(entries, normalized)
    return key === undefined ? undefined : entries.get(key)
  }
  for (const [contractName, entry] of entries) {
    if (normalizeContractName(contractName) === normalized) return entry
  }
  return undefined
}

function isMissingRequiredProp(
  propContract: PropContract,
  usage: ComponentUsageContractMatch['usage'],
  contract: ComponentContract,
  vueMajor: number | undefined
): boolean {
  if (propContract.required !== true) {
    return false
  }
  if (isListenerPropName(propContract.name) || isUniversalProp(propContract.name)) {
    return false
  }
  const provided = collectProvidedPropNames(usage, contract, vueMajor)
  return !provided.has(normalizeContractName(propContract.name))
}

function collectProvidedPropNames(
  usage: ComponentUsageContractMatch['usage'],
  contract: ComponentContract,
  vueMajor: number | undefined
): Set<string> {
  const names = new Set<string>()
  for (const prop of usage.props) {
    names.add(normalizeContractName(prop.name))
  }
  for (const model of usage.models) {
    const mapping = getModelContractNames(model, contract, vueMajor)
    if (!mapping) continue
    const { propName } = mapping
    names.add(normalizeContractName(propName))
    names.add(normalizeContractName(toCamelCase(propName)))
    names.add(normalizeContractName(toKebabCase(propName)))
  }
  return names
}

function isListenerPropName(name: string): boolean {
  return /^on[A-Z]/.test(name)
}

function classifyPropTypeCompatibility(
  prop: VuePropUsage,
  propContract: PropContract
): 'compatible' | 'incompatible' | 'unknown' {
  // A lowercase spelling of a Vue listener prop is native attribute fallthrough.
  if (prop.kind === 'static' && /^on[a-z]/.test(prop.name) && isListenerPropName(propContract.name)) {
    return 'compatible'
  }
  const types = propContract.types
  if (!types || types.length === 0) {
    return 'unknown'
  }
  if (types.some((type) => type.kind === 'any' || type.kind === 'unknown')) {
    return 'compatible'
  }

  const observed = observePropValue(prop)
  if (!observed) {
    return 'unknown'
  }

  const acceptsObserved = types.some((type) => typeAcceptsValue(type, observed))
  if (
    observed.kind === 'string'
    && (
      observed.value === ''
      || observed.value === propContract.name.replace(/\B([A-Z])/g, '-$1').toLowerCase()
    )
  ) {
    let hasBoolean = false
    let hasString = false
    let acceptsTrue = false
    for (const type of types) {
      if (type.kind === 'boolean' || (type.kind === 'literal' && typeof type.value === 'boolean')) {
        hasBoolean = true
        acceptsTrue ||= type.kind === 'boolean' || type.value === true
      } else if (type.kind === 'string' || (type.kind === 'literal' && typeof type.value === 'string')) {
        hasString = true
      }
    }
    if (hasBoolean) {
      // Flattened value types do not preserve Vue's String/Boolean constructor order.
      // A mixed contract is decisive only if both possible casting outcomes agree.
      if (hasString && acceptsObserved !== acceptsTrue) return 'unknown'
      return acceptsTrue ? 'compatible' : 'incompatible'
    }
  }

  return acceptsObserved ? 'compatible' : 'incompatible'
}

function observePropValue(
  prop: VuePropUsage
): ObservedPropValue | undefined {
  if (prop.kind === 'boolean') {
    return { kind: 'string', value: '' }
  }

  if (prop.kind === 'dynamic') {
    // Source facts intentionally retain partial shapes for rules that can use
    // individual fields. Type compatibility needs the complete runtime value.
    if (prop.staticEvidence?.complete === false || prop.staticValue === undefined) {
      return undefined
    }
    return observeStaticValue(prop.staticValue)
  }

  if (prop.kind !== 'static' || prop.value === undefined) {
    return undefined
  }

  return { kind: 'string', value: prop.value }
}

type ObservedPropValue = {
  kind: 'string' | 'boolean' | 'number' | 'object' | 'array' | 'null'
  value: StaticValue
}

function observeStaticValue(value: StaticValue): ObservedPropValue {
  if (value === null) return { kind: 'null', value }
  if (Array.isArray(value)) return { kind: 'array', value }
  if (typeof value === 'object') return { kind: 'object', value }
  if (typeof value === 'string') return { kind: 'string', value }
  if (typeof value === 'number') return { kind: 'number', value }
  return { kind: 'boolean', value }
}

function typeAcceptsValue(
  type: PropTypeDescriptor,
  observed: ObservedPropValue
): boolean {
  if (type.kind === 'literal') {
    if (type.value === undefined) {
      return false
    }
    return type.value === observed.value
  }

  if (type.kind === 'string') {
    return observed.kind === 'string'
  }

  if (type.kind === 'number') {
    return observed.kind === 'number'
  }

  if (type.kind === 'boolean') {
    return observed.kind === 'boolean'
  }

  if (type.kind === 'object') {
    return observed.kind === 'object'
  }

  if (type.kind === 'array') {
    return observed.kind === 'array'
  }

  if (type.kind === 'null') {
    return observed.kind === 'null'
  }

  // Static source facts cannot represent function, symbol or bigint values.
  return false
}

function createMissingRequiredPropDiagnostic(
  match: ComponentUsageContractMatch,
  propContract: PropContract
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)

  return {
    code: 'component-prop-required-missing',
    severity: getComponentLibraryRuleDefaultSeverity('component-prop-required-missing'),
    message: `${usage.componentName} from ${packageName}@${version} requires prop "${propContract.name}".`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-component-usage',
        file: usage.file,
        line: usage.loc.line,
        message: `Template uses <${usage.tag}> without prop "${propContract.name}".`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: 'Installed component metadata marks this prop as required.'
      }
    ],
    fixes: [
      {
        title: `Pass required prop "${propContract.name}" to <${usage.tag}>.`
      }
    ],
    confidence: 'high'
  }
}

function createInvalidPropTypeDiagnostic(
  match: ComponentUsageContractMatch,
  prop: VuePropUsage,
  propContract: PropContract
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)
  const expected = formatPropTypes(propContract.types ?? [])
  const observed = formatObservedProp(prop)

  return {
    code: 'component-prop-type-mismatch',
    severity: getComponentLibraryRuleDefaultSeverity('component-prop-type-mismatch'),
    message: `${usage.componentName} from ${packageName}@${version} prop "${prop.name}" expects ${expected}, got ${observed}.`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-prop-binding',
        file: usage.file,
        line: prop.loc.line,
        message: `Template passes ${observed} to prop "${prop.name}".`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: `Installed component metadata declares prop "${propContract.name}" as ${expected}.`
      }
    ],
    fixes: [
      {
        title: `Update "${prop.name}" to a value accepted by the installed component contract (${expected}).`
      }
    ],
    confidence: 'medium'
  }
}

function formatPropTypes(types: PropTypeDescriptor[]): string {
  if (types.length === 0) {
    return 'an unknown type'
  }
  return types.map((type) => {
    if (type.kind === 'literal') {
      return typeof type.value === 'string' ? `"${type.value}"` : String(type.value)
    }
    return type.kind
  }).join(' | ')
}

function formatObservedProp(prop: VuePropUsage): string {
  if (prop.kind === 'boolean') {
    return 'a bare attribute'
  }
  if (prop.kind === 'static') {
    return prop.value === undefined ? 'a static value' : `static "${prop.value}"`
  }
  if (prop.staticValue !== undefined && prop.staticEvidence?.complete !== false) {
    const observed = observeStaticValue(prop.staticValue)
    return `dynamic ${observed.kind} ${formatStaticValue(observed.value)}`
  }
  return 'a dynamic value'
}

function formatStaticValue(value: StaticValue): string {
  if (typeof value === 'string') return `"${value}"`
  return JSON.stringify(value)
}

function toCamelCase(value: string): string {
  return value.replace(/-([a-zA-Z0-9])/g, (_, char: string) => char.toUpperCase())
}

function toKebabCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase()
}

function isUniversalProp(name: string): boolean {
  return universalProps.has(name) || name.startsWith('data-') || name.startsWith('aria-')
}

function normalizeContractName(name: string): string {
  return name.replace(/[-_:]/g, '').toLowerCase()
}

const universalProps = new Set([
  'class',
  'id',
  'is',
  'key',
  'ref',
  'role',
  'slot',
  'style'
])

function createUnsupportedEventDiagnostic(
  match: ComponentUsageContractMatch,
  eventName: string
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)

  return {
    code: 'component-event-unsupported',
    severity: getComponentLibraryRuleDefaultSeverity('component-event-unsupported'),
    message: `${usage.componentName} from ${packageName}@${version} does not declare event "${eventName}".`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-event-listener',
        file: usage.file,
        line: usage.events.find((event) => event.name === eventName)?.loc.line,
        message: `Template listens to "${eventName}".`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: 'Installed component metadata does not declare this event.'
      }
    ],
    fixes: [],
    confidence: 'high'
  }
}

function createEventPayloadChangedDiagnostic(
  match: ComponentUsageContractMatch,
  event: VueEventUsage,
  eventContract: EventContract
): ComponentLibraryUsageDiagnostic {
  const { library, usage } = match
  const { packageName, version } = getLibraryIdentity(library)
  const signatures = formatEventSignatures(eventContract.signatures)
  const handlerRequired = getHandlerMinimumArity(event)

  return {
    code: 'component-event-payload-changed',
    severity: getComponentLibraryRuleDefaultSeverity('component-event-payload-changed'),
    message: `${usage.componentName} from ${packageName}@${version} declares event "${event.name}" with payload signatures ${signatures}, but the handler requires at least ${handlerRequired} parameters.`,
    file: usage.file,
    evidence: [
      {
        kind: 'source-event-listener',
        file: usage.file,
        line: event.loc.line,
        message: `Template listens to "${event.name}" with ${handlerRequired} required handler parameter${handlerRequired === 1 ? '' : 's'}.`
      },
      {
        kind: 'component-contract',
        file: getContractFile(match),
        message: `Installed component evidence declares payload signatures: ${signatures}.`
      }
    ],
    fixes: [
      {
        title: `Reduce the handler's required parameters to match one of ${signatures}.`
      }
    ],
    confidence: 'high'
  }
}

function classifyEventPayloadCompatibility(
  event: VueEventUsage,
  events: ContractDimension<EventContract>,
  eventContract: EventContract
): 'compatible' | 'incompatible' | 'unknown' {
  if (!event.handler) return 'unknown'
  if (
    event.handler.payloadUsage === 'ignored'
    && event.modifiers.every((modifier) => ['once', 'capture', 'passive'].includes(modifier))
  ) return 'compatible'
  const handlerRequired = getHandlerMinimumArity(event)
  if (handlerRequired === 0 || event.handler.maxArity === null) return 'unknown'
  if (
    events.knowledge !== 'known'
    || events.issues.length > 0
    || eventContract.signatures.length === 0
  ) return 'unknown'
  return eventContract.signatures.every((signature) => (
    signature.maxArity !== null && signature.maxArity < handlerRequired
  ))
    ? 'incompatible'
    : 'compatible'
}

function getLibraryIdentity(library: ComponentLibraryEvidence): {
  packageName: string
  version: string
} {
  const packageInfo = library.package as ComponentLibraryEvidence['package'] & { name?: string }
  return {
    packageName: library.package.canonicalName ?? packageInfo.name ?? library.package.dependencyName ?? 'unknown',
    version: library.package.installedVersion ?? library.package.declaredVersion ?? 'unknown'
  }
}

function getContractFile(match: ComponentUsageContractMatch): string | undefined {
  return match.contract.sources[0]?.path
}

function getHandlerMinimumArity(event: VueEventUsage): number {
  return event.handler?.minArity ?? event.handler?.parameters.length ?? 0
}

function formatEventSignatures(signatures: EventSignature[]): string {
  return signatures.map(formatEventSignature).join(' | ')
}

function formatEventSignature(signature: EventSignature): string {
  return `(${signature.parameters.map((parameter, index) => {
    const name = parameter.name ?? `arg${index + 1}`
    return `${parameter.rest ? '...' : ''}${name}${parameter.optional ? '?' : ''}`
  }).join(', ')})`
}
