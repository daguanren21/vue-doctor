import {
  extractComponentLibraryContracts,
  type ComponentContract,
  type ComponentContractMap,
  type ComponentLibraryEvidence
} from '@daguanren21/vue-doctor-component-library'
import { resolveVueVersion } from '@daguanren21/vue-doctor-core'
import type {
  ComponentOwnership,
  ComponentLibraryCoverage,
  ContractKnowledge,
  CoverageProblem,
  CoverageStatus,
  DoctorCoverage,
  ProjectContext,
  ProjectContextIssue,
  ProjectPackageContext
} from '@daguanren21/vue-doctor-core'
import {
  classifyComponentPropSupport,
  ContractNameIndex,
  isComponentEventListener,
  type ComponentUsageContractMatch
} from '@daguanren21/vue-doctor-rule-pack-component-library'
import type { VueComponentUsage, VueSourceUsageReport } from '@daguanren21/vue-doctor-source'
import { indexTargetPackages, frameworkComponentOwnership } from './framework-components.js'

export interface AnalyzeComponentLibrariesOptions {
  source: VueSourceUsageReport
  libraries: ComponentLibraryEvidence[]
  contextIssues?: ProjectContextIssue[]
  projectContext?: ProjectContext
  vueVersions?: Readonly<Record<string, string | undefined>>
}

export interface ComponentLibraryAnalysis {
  coverage: DoctorCoverage
  matches: ComponentUsageContractMatch[]
  ownership: ComponentOwnership[]
}

interface ContractCandidate {
  library: ComponentLibraryEvidence
  contracts: ComponentContractMap
}

interface CandidateState {
  candidate: ContractCandidate
  detected: boolean
  detectedUsageCount: number
  matched: ComponentUsageContractMatch[]
  unmatchedAfterAttribution: boolean
  ambiguous: boolean
  ownershipProblems: CoverageProblem[]
}

type MatchDecision =
  | { kind: 'match'; candidate: ContractCandidate; contract: ComponentContract; origin: 'direct-import' | 'registered-plugin' | 'unique-contract' }
  | { kind: 'attributed-unmatched'; candidate: ContractCandidate; origin: 'direct-import' | 'registered-plugin' }
  | { kind: 'ambiguous'; candidates: ContractCandidate[] }
  | { kind: 'unmatched' }

const statusRank: Record<CoverageStatus, number> = {
  complete: 0,
  partial: 1,
  blocked: 2
}

export async function analyzeComponentLibraries(
  options: AnalyzeComponentLibrariesOptions,
  selection?: {
    owners: ReadonlyMap<string, ProjectPackageContext>
    libraryUsages: readonly VueComponentUsage[]
  }
): Promise<ComponentLibraryAnalysis> {
  const owners = selection?.owners ?? indexTargetPackages(options.projectContext)
  const names = selection && options.libraries.some(library =>
    library.runtime === false && library.artifacts.declarationEntries.length > 0
  ) ? collectLookupNames(selection.libraryUsages) : undefined
  const candidates = await Promise.all(options.libraries.map(async library => ({
    library,
    contracts: await extractContracts(library, names)
  })))
  const byPackage = new Map<ProjectPackageContext, ContractCandidate[]>()
  for (const pkg of options.projectContext?.packages ?? []) {
    const allowed = Object.values(pkg.inventory.packages)
    byPackage.set(pkg, candidates.filter(candidate => allowed.some(identity =>
      isSamePackageIdentity(identity, candidate.library.package)
    )))
  }
  const states = new Map(candidates.map((candidate) => [candidate, createCandidateState(candidate)]))
  const matches: ComponentUsageContractMatch[] = []
  const ownership: ComponentOwnership[] = []
  const unresolvedCompilerFiles = new Set<string>()
  const pluginsByApp = new Map<string | undefined, Set<string>>()
  for (const plugin of options.source.globalPlugins) {
    const name = plugin.package.packageName
    if (!name) continue
    const names = pluginsByApp.get(plugin.applicationId)
    if (names) names.add(name)
    else pluginsByApp.set(plugin.applicationId, new Set([name]))
  }

  for (const usage of options.source.components) {
    const owner = owners.get(usage.file)
    const framework = frameworkComponentOwnership(usage, owner)
    if (framework === 'framework') {
      ownership.push({ status: 'unmatched', candidates: [] })
      continue
    }
    const pkg = owner ?? applicationPackage(usage, options.projectContext)
    const scopedCandidates = pkg ? byPackage.get(pkg)! : candidates
    const decision = chooseLibrary(usage, scopedCandidates, pluginsByApp.get(usage.applicationId))
    if (framework === 'unresolved' && decision.kind !== 'unmatched') {
      unresolvedCompilerFiles.add(usage.file)
      ownership.push({ status: 'unmatched', candidates: [] })
      continue
    }

    if (decision.kind === 'match') {
      const state = states.get(decision.candidate)!
      const matchedUsage = withMatchedOrigin(usage, decision.candidate, decision.origin)
      state.detected = true
      state.detectedUsageCount += 1
      const match = {
        usage: matchedUsage,
        library: decision.candidate.library,
        contract: decision.contract,
        contracts: decision.candidate.contracts
      }
      state.matched.push(match)
      matches.push(match)
      ownership.push({
        status: 'matched',
        package: decision.candidate.library.package,
        evidence: decision.origin,
        candidates: [decision.candidate.library.package]
      })
      continue
    }

    if (decision.kind === 'attributed-unmatched') {
      const state = states.get(decision.candidate)!
      state.detected = true
      state.detectedUsageCount += 1
      state.unmatchedAfterAttribution = true
      ownership.push({
        status: 'matched',
        package: decision.candidate.library.package,
        evidence: decision.origin,
        candidates: [decision.candidate.library.package]
      })
      continue
    }

    if (decision.kind === 'ambiguous') {
      const ambiguousStates = decision.candidates.map((candidate) => states.get(candidate)!)
      for (const state of ambiguousStates) {
        state.detected = true
        state.ambiguous = true
      }

      const problemOwner = [...ambiguousStates].sort((first, second) => (
        first.candidate.library.package.canonicalName.localeCompare(second.candidate.library.package.canonicalName)
      ))[0]
      problemOwner?.ownershipProblems.push(createAmbiguousOwnershipProblem(usage, decision.candidates))
      ownership.push({
        status: 'ambiguous',
        candidates: decision.candidates.map((candidate) => candidate.library.package)
      })
      continue
    }

    ownership.push({ status: 'unmatched', candidates: [] })
  }

  const failedFiles = deriveSourceFailures(options.source)
  const discoveryIssues = options.source.discoveryIssues ?? []
  const contextIssues: ProjectContextIssue[] = [...(options.contextIssues ?? [])]
  for (const file of unresolvedCompilerFiles) {
    contextIssues.push({
      code: 'component-ownership-unavailable', file, targetFiles: [file],
      message: 'The installed Vue version is unknown; compiler-reserved tags cannot be attributed to a component library.'
    })
  }
  const sourceStatus: CoverageStatus = failedFiles.length > 0 || discoveryIssues.length > 0 || contextIssues.length > 0
    ? 'partial'
    : 'complete'
  const libraries = candidates
    .map((candidate) => states.get(candidate)!)
    .filter((state) => state.detected)
    .map((state) => toLibraryCoverage(state, options.vueVersions))
  const status = worstStatus([sourceStatus, ...libraries.map((library) => library.status)])

  return {
    coverage: {
      status,
      source: {
        status: sourceStatus,
        scannedFileCount: options.source.files.length,
        failedFiles,
        ...(discoveryIssues.length > 0 ? { discoveryIssues } : {}),
        ...(contextIssues.length > 0 ? { contextIssues } : {})
      },
      componentLibraries: libraries
    },
    matches,
    ownership
  }
}

function collectLookupNames(usages: readonly VueComponentUsage[]) {
  const names = new Set<string>()
  for (const usage of usages) {
    if (usage.origin?.kind === 'local-import') continue
    if (usage.origin?.importedName) names.add(usage.origin.importedName)
    names.add(usage.componentName)
    names.add(usage.tag)
  }
  return names
}

function applicationPackage(usage: VueComponentUsage, projectContext: ProjectContext | undefined) {
  if (!projectContext || !usage.applicationId) return undefined
  const application = projectContext.applications.find(item => item.id === usage.applicationId)
  return application ? projectContext.packages.find(item => item.root === application.packageRoot) : undefined
}

function isSamePackageIdentity(
  left: ComponentLibraryEvidence['package'],
  right: ComponentLibraryEvidence['package']
): boolean {
  if (left.packageJsonPath && right.packageJsonPath) return left.packageJsonPath === right.packageJsonPath
  return left.dependencyName === right.dependencyName && left.canonicalName === right.canonicalName
}

async function extractContracts(library: ComponentLibraryEvidence, names?: ReadonlySet<string>): Promise<ComponentContractMap> {
  try {
    return await extractComponentLibraryContracts(library, names)
  } catch (error) {
    return {
      components: new Map(),
      sources: [],
      problems: [{
        message: `Component contract extraction failed: ${error instanceof Error ? error.message : String(error)}`
      }]
    }
  }
}

function deriveSourceFailures(source: VueSourceUsageReport) {
  return source.fileResults.flatMap((file) => file.blocks
    .filter((block) => block.status === 'failed')
    .map((block) => ({
      file: file.file,
      block: block.kind,
      message: block.message ?? 'Source block parsing failed.'
    })))
    .sort((left, right) => (
      compareText(left.file, right.file)
      || compareText(left.block, right.block)
      || compareText(left.message, right.message)
    ))
}

function createCandidateState(candidate: ContractCandidate): CandidateState {
  return {
    candidate,
    detected: false,
    detectedUsageCount: 0,
    matched: [],
    unmatchedAfterAttribution: false,
    ambiguous: false,
    ownershipProblems: []
  }
}

function chooseLibrary(
  usage: VueComponentUsage,
  candidates: ContractCandidate[],
  plugins: ReadonlySet<string> | undefined
): MatchDecision {
  if (usage.origin?.kind === 'local-import') return { kind: 'unmatched' }
  const direct = usage.origin?.kind === 'direct-import' ? usage.origin.package : undefined
  let selected: ContractCandidate | undefined
  let contract: ComponentContract | undefined
  let registered = false
  let ties: ContractCandidate[] | undefined

  for (const candidate of candidates) {
    const roots = candidate.library.package.importRoots
    if (direct && !roots.includes(direct.packageName)) continue
    const found = findContract(usage, candidate)
    // A direct import proves ownership even without a usable contract.
    if (!direct && !found) continue
    const preferred = !direct && !!plugins && roots.some(root => plugins.has(root))
    if (registered && !preferred) continue
    if (!selected || (preferred && !registered)) {
      selected = candidate
      contract = found
      registered = preferred
      ties = undefined
    } else {
      ties ??= [selected]
      ties.push(candidate)
    }
  }

  if (!selected) return { kind: 'unmatched' }
  if (ties) return { kind: 'ambiguous', candidates: ties }
  if (!contract) return { kind: 'attributed-unmatched', candidate: selected, origin: 'direct-import' }
  const origin = direct ? 'direct-import' : registered ? 'registered-plugin' : 'unique-contract'
  return { kind: 'match', candidate: selected, contract, origin }
}

function findContract(usage: VueComponentUsage, candidate: ContractCandidate): ComponentContract | undefined {
  const { components } = candidate.contracts
  const imported = usage.origin?.importedName
  return (imported ? components.get(imported) : undefined)
    ?? (usage.componentName ? components.get(usage.componentName) : undefined)
    ?? (usage.tag && usage.tag !== usage.componentName ? components.get(usage.tag) : undefined)
}

function withMatchedOrigin(
  usage: VueComponentUsage,
  candidate: ContractCandidate,
  origin: 'direct-import' | 'registered-plugin' | 'unique-contract'
): VueComponentUsage {
  if (origin === 'direct-import') {
    return usage
  }

  return {
    ...usage,
    origin: {
      kind: origin === 'registered-plugin' ? 'global-plugin' : 'unique-contract-match',
      package: {
        specifier: candidate.library.package.canonicalName,
        packageName: candidate.library.package.canonicalName
      }
    }
  }
}

function toLibraryCoverage(
  state: CandidateState,
  vueVersions: AnalyzeComponentLibrariesOptions['vueVersions']
): ComponentLibraryCoverage {
  const { library, contracts } = state.candidate
  const contractSources = contracts.sources.map((source) => ({
    kind: 'component-contract' as const,
    source: source.source,
    file: source.path
  }))
  const extractionProblems: CoverageProblem[] = contracts.problems.map((problem) => ({
    code: 'component-library-contracts-partial',
    message: problem.message,
    evidence: problem.path
      ? [{ kind: 'component-contract', file: problem.path }]
      : []
  }))
  const { dimensions, checkedDimensionIncomplete } = aggregateDimensions(state.matched, vueVersions)
  const blocked = contracts.components.size === 0
  const partial = state.ambiguous
    || state.unmatchedAfterAttribution
    || extractionProblems.length > 0
    || checkedDimensionIncomplete
  const problems = blocked
    ? [createUnavailableContractsProblem(library, contractSources)]
    : [...extractionProblems, ...state.ownershipProblems]

  return {
    package: library.package,
    status: blocked ? 'blocked' : partial ? 'partial' : 'complete',
    contractSources,
    detectedUsageCount: state.detectedUsageCount,
    matchedUsageCount: state.matched.length,
    dimensions,
    problems
  }
}

function aggregateDimensions(
  matches: readonly ComponentUsageContractMatch[],
  vueVersions: AnalyzeComponentLibrariesOptions['vueVersions']
) {
  const index = new ContractNameIndex()
  const dimensions: ComponentLibraryCoverage['dimensions'] = {
    props: 'unknown', events: 'unknown', models: 'unknown', slots: 'unknown'
  }
  let checkedDimensionIncomplete = false
  for (let i = 0; i < matches.length; i++) {
    const { usage, contract, contracts } = matches[i]!
    const events = contract.events.knowledge
    const slots = contract.slots.knowledge
    const models = combineKnowledge(contract.props.knowledge, events)
    let props = contract.props.knowledge
    if (props === 'known') {
      for (const prop of usage.props) {
        if (classifyComponentPropSupport(contract, prop.name, contracts, undefined, index) === 'unknown') {
          props = 'partial'
          break
        }
      }
    }
    dimensions.props = i ? combineKnowledge(dimensions.props, props) : props
    dimensions.events = i ? combineKnowledge(dimensions.events, events) : events
    dimensions.models = i ? combineKnowledge(dimensions.models, models) : models
    dimensions.slots = i ? combineKnowledge(dimensions.slots, slots) : slots

    if (checkedDimensionIncomplete) continue
    checkedDimensionIncomplete = (usage.props.length > 0 && props !== 'known')
      || (usage.slots.length > 0 && slots !== 'known')
      || (usage.models.length > 0 && models !== 'known')
    if (!checkedDimensionIncomplete && events !== 'known' && usage.events.length) {
      const major = resolveVueVersion(vueVersions?.[usage.file])?.major
      checkedDimensionIncomplete = usage.events.some(event => isComponentEventListener(event, major))
    }
  }
  return { dimensions, checkedDimensionIncomplete }
}

function combineKnowledge(first: ContractKnowledge, second: ContractKnowledge): ContractKnowledge {
  if (first === 'known' && second === 'known') {
    return 'known'
  }
  if (first === 'unknown' && second === 'unknown') {
    return 'unknown'
  }
  return 'partial'
}

function createUnavailableContractsProblem(
  library: ComponentLibraryEvidence,
  contractSources: ComponentLibraryCoverage['contractSources']
): CoverageProblem {
  return {
    code: 'component-library-contracts-unavailable',
    message: `No usable component contracts were extracted for ${library.package.canonicalName}.`,
    evidence: contractSources.length > 0
      ? contractSources
      : [{
          kind: 'component-library-package',
          file: library.package.packageJsonPath,
          message: `Installed package ${library.package.canonicalName} was attributed from source usage.`
        }]
  }
}

function createAmbiguousOwnershipProblem(
  usage: VueComponentUsage,
  candidates: ContractCandidate[]
): CoverageProblem {
  const packageNames = candidates.map((candidate) => candidate.library.package.canonicalName).sort()
  return {
    code: 'component-usage-ownership-ambiguous',
    message: `${usage.componentName} matches multiple component libraries: ${packageNames.join(', ')}.`,
    evidence: [{
      kind: 'source-component-usage',
      file: usage.file,
      line: usage.loc.line,
      message: `Ownership of ${usage.componentName} could not be resolved.`
    }]
  }
}

function worstStatus(statuses: CoverageStatus[]): CoverageStatus {
  return statuses.reduce((worst, status) => (
    statusRank[status] > statusRank[worst] ? status : worst
  ), 'complete')
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
