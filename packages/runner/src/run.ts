import { createComponentLibraryEvidence } from '@daguanren21/vue-doctor-component-library'
import {
  applyDoctorConfigToDiagnostics,
  applyDoctorRuleMetadata,
  classifyVueFramework,
  createDoctorDomainCoverage,
  createDoctorRuleRegistry,
  createProjectInventory,
  isDoctorRuleEnabled,
  loadDoctorConfig,
  mergeDoctorConfig,
  resolveConfiguredUiLibraries,
  resolveDoctorRunOptions,
  validateConfiguredDoctorRuleCodes
} from '@daguanren21/vue-doctor-core'
import type {
  DoctorCoverage,
  DoctorConfig,
  DoctorReport,
  DoctorRuleCatalog,
  DoctorRunOptions,
  EvidenceLocation,
  Diagnostic,
  PackageResolution,
  ProjectInventory,
  RuleSeveritySetting,
  SkippedCheck,
  UiLibraryConfig
} from '@daguanren21/vue-doctor-core'
import {
  discoverProjectEslintRulePack,
  type DiscoveredProjectEslintRulePack,
  type PreparedProjectEslintRulePack,
  type ProjectEslintPackageRequest
} from '@daguanren21/vue-doctor-rule-pack-eslint'
import { componentLibraryRuleDefinitions } from '@daguanren21/vue-doctor-rule-pack-component-library/rules'
import {
  discoverTargetFiles,
  extractDoctorSuppressions,
  readSourceDocuments,
  VueScriptHandoff,
  type SourceSuppressionScan,
  type TargetFiles
} from '@daguanren21/vue-doctor-source'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { scanDoctorSource } from './source-analysis.js'
import { generationSnapshot, type TargetReads } from './source-workspace.js'
import { analyzeComponentLibraries } from './analysis.js'
import { enrichDiagnosticsWithGitAttribution } from './git-attribution.js'
import { mergeRuleResults, runRulePacks, selectRulePackSourceExtensions } from './rule-packs.js'
import { createBuiltinRuleComposition, runAnalysisRules } from './builtin-composition.js'
import type { ComponentCheckCache } from './component-checks.js'
import { buildProjectContext, contextualizeSourceUsage } from './context.js'
import { finalizeDoctorReport } from './report-contract.js'
import { indexTargetPackages, isFrameworkComponentUsage } from './framework-components.js'
import {
  createDoctorAnalysisSession,
  type DoctorRunGenerationContext
} from './session.js'

// Leave room for the component checks and report while the parser pool would
// otherwise be waiting for its idle timeout. This is a release trigger, not a cap.
const releaseWorkersAtRss = 1024 * 1024 * 1024

export async function runDoctor(options: DoctorRunOptions = {}): Promise<DoctorReport> {
  const session = createDoctorAnalysisSession(options, { sourceWorkspaceOptions: { retainFacts: false } })
  try {
    return await session.run()
  } finally {
    await session.close()
  }
}

async function prepareProject(options: DoctorRunOptions, generationContext?: DoctorRunGenerationContext) {
  const root = resolve(options.root ?? process.cwd())
  const config = await measurePhase(generationContext, 'config', async () => {
    const loaded = await loadDoctorConfig({ root, configFile: options.configFile })
    const merged = mergeDoctorConfig(loaded.config, options.config)
    options.onConfigResolved?.(merged)
    return merged
  })
  const configuredRules = config.rules ?? {}
  const eslintMode = config.eslint?.mode ?? 'auto'
  const staticComposition = createBuiltinRuleComposition()
  const withoutStaticEslint = {
    catalogs: staticComposition.catalogs.filter(catalog => catalog.name !== 'eslint'),
    packs: staticComposition.packs.filter(pack => pack.name !== 'eslint')
  }
  const discoveryComposition = eslintMode === 'off' ? withoutStaticEslint : staticComposition
  const configuredUiLibraries = resolveConfiguredUiLibraries(config)
  const includePackages = configuredUiLibraries.map(library => library.package)
  const inventory = await measurePhase(generationContext, 'inventory', () => (
    createProjectInventory({ root, includePackages })
  ))
  const resolved = resolveDoctorRunOptions(options, config)
  const vueVersion = inventory.vue?.installedVersion ?? inventory.vue?.declaredVersion
  let targetFiles = freezeTargetFiles(await measurePhase(
    generationContext,
    'targetDiscovery',
    () => discoverTargetFiles({
      root: inventory.root,
      scope: resolved.scope,
      files: resolved.files,
      extensions: [
        ...selectTargetSourceExtensions(
          [...discoveryComposition.packs, ...(config.rulePacks ?? [])],
          configuredRules
        )
      ]
    })
  ))
  const scriptHandoff = generationContext ? new VueScriptHandoff('syntax-only') : undefined
  const targetReads: TargetReads | undefined = generationContext ? new Map() : undefined
  const buildContext = () => measurePhase(generationContext, 'projectContext', () => (
    buildProjectContext({
      root: inventory.root, rootInventory: inventory, targetFiles, includePackages,
      workspace: generationContext?.sourceWorkspace, scriptHandoff, targetReads,
      fuseVue: eslintMode === 'off' && ![...discoveryComposition.packs, ...(config.rulePacks ?? [])]
        .some(pack => pack.sourceAnalysisProfiles?.length)
    })
  ))
  let builtContext = await buildContext()
  let projectEslint: DiscoveredProjectEslintRulePack | undefined
  const discover = async () => {
    const pack = await discoverProjectEslintRulePack({
      root: inventory.root,
      configFile: config.eslint?.configFile,
      packages: await projectEslintPackageRequests(
        inventory.root, targetFiles, builtContext.projectContext.packages.map(item => item.root)
      )
    })
    if (!pack && eslintMode === 'project') {
      throw new Error('Doctor config eslint.mode "project" requires an eslint.config.* file in the project.')
    }
    return pack
  }
  const mergeFiles = async (pack: DiscoveredProjectEslintRulePack) => {
    const files = new Set(targetFiles.files)
    for (const file of pack.files) files.add(file)
    if (files.size === targetFiles.files.length) return false
    targetFiles = freezeTargetFiles({ ...targetFiles, files: [...files].sort(compareText) })
    targetReads?.clear()
    builtContext = await buildContext()
    return true
  }
  try {
    if (eslintMode === 'auto' || eslintMode === 'project') {
      projectEslint = await discover()
      if (projectEslint && await mergeFiles(projectEslint)) {
        const roots = new Set(projectEslint.packageRoots.map(root => resolve(root)))
        if (builtContext.projectContext.packages.some(item => !roots.has(resolve(item.root)))) {
          const previous = projectEslint
          projectEslint = undefined
          await previous.dispose()
          projectEslint = await discover()
          if (projectEslint) await mergeFiles(projectEslint)
        }
      }
    }
  } catch (error) {
    await projectEslint?.dispose()
    throw error
  }

  const base = projectEslint ? withoutStaticEslint : discoveryComposition
  const external = config.rulePacks ?? []
  function resolveRules(prepared?: PreparedProjectEslintRulePack) {
    const packs = prepared ? [...base.packs, prepared.pack] : base.packs
    const catalogs = [
      ...base.catalogs,
      ...(prepared ? [{ name: 'eslint', rules: prepared.pack.rules }] : []),
      ...external.map(({ name, rules }) => ({ name, rules }))
    ]
    const ruleRegistry = createDoctorRuleRegistry(catalogs.map(catalog => catalog.rules))
    validateConfiguredDoctorRuleCodes(configuredRules, ruleRegistry)
    if (prepared) validateProjectEslintOverrides(configuredRules, prepared.hostDisabledRuleCodes)
    return { packs, catalogs, ruleRegistry }
  }
  return {
    config, configuredRules, configuredUiLibraries, inventory, vueVersion, targetFiles, builtContext,
    projectEslint, resolveRules, scriptHandoff, targetReads, sourcePacks: [...base.packs, ...external]
  }
}

/** Execute one uncached generation for an analysis session. */
export async function runDoctorGeneration(
  options: DoctorRunOptions = {},
  generationContext: DoctorRunGenerationContext
): Promise<DoctorReport> {
  const {
    config, configuredRules, configuredUiLibraries, inventory, vueVersion, targetFiles, builtContext,
    projectEslint, resolveRules, sourcePacks, scriptHandoff, targetReads
  } = await prepareProject(options, generationContext)
  try {
    const scannedSource = await measurePhase(generationContext, 'sourceAnalysis', () => (
      scanDoctorSource({
        targetFiles,
        vueVersion,
        vueVersions: builtContext.vueVersions,
        analysisProfiles: sourcePacks.flatMap((pack) => (
          pack.rules.some((rule) => isDoctorRuleEnabled(rule, configuredRules))
            ? pack.sourceAnalysisProfiles ?? []
            : []
        )),
        scriptHandoff,
        workspace: generationContext.sourceWorkspace
      }, generationSnapshot, targetReads)
    ))
    const workspace = generationContext.sourceWorkspace
    if (!workspace.retainFacts || process.memoryUsage.rss() >= releaseWorkersAtRss) {
      await workspace.releaseIdleWorkers()
    }
    const preparedEslint = await projectEslint?.prepare(scannedSource.sourceTexts)
    const { packs, catalogs, ruleRegistry } = resolveRules(preparedEslint)
    const executionPacks = [...packs, ...(config.rulePacks ?? [])]
    const owners = indexTargetPackages(builtContext.projectContext)
    const source = contextualizeSourceUsage(builtContext, scannedSource.source, owners)
    const libraryUsages = source.components.filter(usage => !isFrameworkComponentUsage(usage, owners.get(usage.file)))
    const observedPackageNames = new Set<string>()
    for (const usage of libraryUsages) {
      const name = usage.origin?.package?.packageName
      if (name) observedPackageNames.add(name)
    }
    for (const plugin of source.globalPlugins) {
      if (plugin.package.packageName) observedPackageNames.add(plugin.package.packageName)
    }
    const packageIdentities = selectComponentLibraryPackages(
      collectProjectPackages(inventory, builtContext.projectContext.packages.map((item) => item.inventory)),
      configuredUiLibraries,
      config.ui?.autoDetect !== false,
      observedPackageNames
    )
    const libraries = await measurePhase(generationContext, 'componentContracts', () => (
      Promise.all(packageIdentities.map((packageIdentity) => (
        createComponentLibraryEvidence({
          runtime: config.ui?.runtimeContracts === true,
          cache: true,
          package: packageIdentity,
          observedSubpaths: libraryUsages
            .filter((usage) => usage.origin?.kind === 'direct-import'
              && usage.origin.package
              && packageIdentity.importRoots.includes(usage.origin.package.packageName))
            .map((usage) => usage.origin!.package!.subpath)
            .filter((subpath): subpath is string => subpath !== undefined)
        })
      )))
    ))
    const configuredNames = new Set(configuredUiLibraries.map((library) => library.package))
    const candidateLibraries = libraries.filter((library) => (
      library.package.source === 'installed'
      || configuredNames.has(library.package.dependencyName)
      || configuredNames.has(library.package.canonicalName)
    ))
    const analysis = await measurePhase(generationContext, 'componentAnalysis', () => (
      analyzeComponentLibraries({
        source,
        libraries: candidateLibraries,
        vueVersions: builtContext.vueVersions,
        projectContext: builtContext.projectContext,
        contextIssues: builtContext.projectContext.issues
      }, { owners, libraryUsages })
    ))
    for (const file of scannedSource.invalidEncodingFiles) {
      if (analysis.coverage.source.failedFiles.some(failure => failure.file === file)) continue
      analysis.coverage.source.failedFiles.push({
        file, block: 'document',
        message: 'Source file contains invalid UTF-8 encoding; analysis evidence is incomplete.'
      })
    }
    if (scannedSource.invalidEncodingFiles.size) {
      if (analysis.coverage.source.status === 'complete') analysis.coverage.source.status = 'partial'
      if (analysis.coverage.status === 'complete') analysis.coverage.status = 'partial'
    }
    const builtin = await measurePhase(generationContext, 'builtinRules', () => runAnalysisRules({
      source,
      matches: analysis.matches,
      rules: configuredRules,
      vueVersion,
      vueVersions: builtContext.vueVersions
    }, scannedSource.diagnostics, ruleRegistry, generationContext.componentChecks))
    applyRequiredComponentSkipCoverage(analysis.coverage, builtin.skippedChecks)
    const sourceExtensions = selectRulePackSourceExtensions(
      executionPacks,
      configuredRules,
      {
        vueVersion,
        vueVersions: builtContext.vueVersions,
        files: targetFiles.files
      }
    )
    const documents = await measurePhase(generationContext, 'documents', async () => (
      sourceExtensions.length || projectEslint?.files.length
        ? readSourceDocuments(inventory.root, {
            targetFiles,
            sourceTexts: scannedSource.sourceTexts,
            invalidEncodingFiles: scannedSource.invalidEncodingFiles,
            readFailures: scannedSource.readFailures,
            preparedDocuments: scannedSource.preparedDocuments
          })
        : undefined
    ))
    const packContext = executionPacks.length ? {
      inventory,
      source,
      components: source.components.map((usage, index) => ({
        usage,
        ownership: analysis.ownership[index]!
      })),
      rules: configuredRules,
      projectContext: builtContext.projectContext,
      targetFiles,
      sourceFacts: scannedSource.sourceFacts,
      ...(documents ? { documents } : {})
    } : undefined
    const external = config.rulePacks
    const results = mergeRuleResults(
      builtin,
      packContext && packs.length
        ? await measurePhase(generationContext, 'builtinRules', () => runRulePacks(packs, packContext))
        : undefined,
      packContext && external?.length
        ? await measurePhase(generationContext, 'externalRules', () => runRulePacks(external, packContext))
        : undefined
    )
    const { checks, skippedChecks, externalReports } = results
    if (results.incomplete && analysis.coverage.status === 'complete') analysis.coverage.status = 'partial'
    const configuredDiagnostics = applyDoctorRuleMetadata(
      applyDoctorConfigToDiagnostics(results.diagnostics, config), catalogs
    )
    const attributedDiagnostics = await measurePhase(generationContext, 'report', async () => (
      config.gitAttribution === false
        ? configuredDiagnostics
        : enrichDiagnosticsWithGitAttribution(inventory.root, configuredDiagnostics)
    ))
    const ruleOrder = new Map([...ruleRegistry.keys()].map((code, index) => [code, index]))
    const diagnostics = stabilizeDiagnostics(attributedDiagnostics, ruleOrder)
    const stableSkippedChecks = stabilizeSkippedChecks(skippedChecks, ruleOrder, generationContext.componentChecks)
    const domainCoverage = createDoctorDomainCoverage({
      catalogs,
      diagnostics,
      skippedChecks: stableSkippedChecks,
      checks,
      rulePacks: externalReports,
      sourceStatus: analysis.coverage.source.status
    })
    const viteVersion = inventory.vite?.installedVersion ?? inventory.vite?.declaredVersion
    const uiLibraries = [...new Set([
      ...configuredUiLibraries.map((library) => library.package),
      ...analysis.coverage.componentLibraries.map((library) => library.package.canonicalName)
    ])].sort(compareText)
    const stableInventory = {
      ...inventory,
      packages: Object.fromEntries(Object.entries(inventory.packages).sort(([left], [right]) => compareText(left, right)))
    }

    const report: DoctorReport = {
      project: {
        root: inventory.root,
        ...(vueVersion ? { vueVersion } : {}),
        ...(viteVersion ? { viteVersion } : {}),
        vueFramework: classifyVueFramework(vueVersion),
        uiLibraries
      },
      inventory: stableInventory,
      coverage: analysis.coverage,
      diagnostics,
      skippedChecks: stableSkippedChecks,
      checks,
      domainCoverage,
      projectContext: builtContext.projectContext,
      ...(preparedEslint ? { ruleCatalogs: [{ name: 'eslint', rules: preparedEslint.pack.rules }] } : {}),
      ...(externalReports ? { rulePacks: externalReports } : {})
    }
    const suppressionScans: SourceSuppressionScan[] = []
    for (const [file, text] of scannedSource.sourceTexts) {
      const scan = extractDoctorSuppressions(file, text)
      if (!scan.directives.length) continue
      if (scannedSource.invalidEncodingFiles.has(file)) {
        scan.complete = false
        scan.issues.push({ message: 'Invalid UTF-8 encoding prevents safe suppression.' })
      }
      suppressionScans.push(scan)
    }
    return await measurePhase(generationContext, 'report', async () => finalizeDoctorReport(report, {
      target: targetFiles,
      generation: generationContext.generation,
      suppression: suppressionScans.length ? {
        scans: suppressionScans,
        registeredRuleCodes: ruleRegistry.keys()
      } : undefined
    }))
  } finally {
    await projectEslint?.dispose()
  }
}

/** Resolve static and project-derived rule catalogs without executing a Doctor analysis. */
export async function resolveDoctorRuleCatalogs(options: DoctorRunOptions = {}): Promise<DoctorRuleCatalog[]> {
  const { inventory, targetFiles, projectEslint: prepared, resolveRules } = await prepareProject(options)
  try {
    const documents = prepared ? await readSourceDocuments(inventory.root, {
      targetFiles: { ...targetFiles, files: [...prepared.files] }
    }) : []
    const projectRules = await prepared?.prepare(new Map(documents
      .filter(document => !document.textUnavailable)
      .map(document => [document.file, document.text])))
    return resolveRules(projectRules).catalogs
  } finally {
    await prepared?.dispose()
  }
}

async function projectEslintPackageRequests(
  projectRoot: string,
  targetFiles: TargetFiles,
  packageRoots: readonly string[]
): Promise<ProjectEslintPackageRequest[]> {
  const safeTargets = await safeEslintTargets(projectRoot, targetFiles)
  const workspace = await discoverEslintWorkspace(projectRoot, safeTargets)
  const roots = [...new Set([
    resolve(projectRoot),
    ...packageRoots.map(root => resolve(root)),
    ...workspace.packageRoots
  ])]
    .filter(root => root === resolve(projectRoot) || safeTargets.some(target => (
      isPathInside(root, target) || isPathInside(target, root)
    )))
    .sort(compareText)
  return roots.map(root => ({
    root,
    patterns: eslintPatternsForPackage(root, safeTargets),
    configFiles: workspace.configFiles.filter(configFile => nearestOwnerRoot(configFile, roots) === root)
  }))
}

async function discoverEslintWorkspace(
  projectRoot: string,
  safeTargets: readonly string[]
): Promise<{ packageRoots: string[]; configFiles: string[] }> {
  const ignored = new Set(['node_modules', 'dist', '.git', '.worktrees', '.nuxt', '.output', 'coverage'])
  const packageRoots = new Set<string>()
  const configFiles = new Set<string>()
  const configNames = new Set(['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts'])
  const pending: string[] = []
  for (const target of safeTargets) {
    try {
      const information = await stat(target)
      if (information.isDirectory()) pending.push(target)
      else await inspectAncestors(resolve(target, '..'))
    } catch {
      // Safe-target validation already recorded or rejected this path.
    }
  }
  const visited = new Set<string>()
  while (pending.length > 0) {
    const directory = pending.pop()!
    if (visited.has(directory)) continue
    visited.add(directory)
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name)) pending.push(resolve(directory, entry.name))
      } else if (entry.name === 'package.json') {
        if (directory !== resolve(projectRoot)) packageRoots.add(directory)
      } else if (configNames.has(entry.name)) {
        configFiles.add(resolve(directory, entry.name))
      }
    }
  }
  return {
    packageRoots: [...packageRoots].sort(compareText),
    configFiles: [...configFiles].sort(compareText)
  }

  async function inspectAncestors(start: string): Promise<void> {
    let directory = start
    while (isPathInside(projectRoot, directory)) {
      await inspectDirectory(directory)
      if (directory === resolve(projectRoot)) break
      directory = resolve(directory, '..')
    }
  }

  async function inspectDirectory(directory: string): Promise<void> {
    try {
      await access(resolve(directory, 'package.json'))
      if (directory !== resolve(projectRoot)) packageRoots.add(directory)
    } catch {}
    for (const name of configNames) {
      try {
        await access(resolve(directory, name))
        configFiles.add(resolve(directory, name))
      } catch {}
    }
  }
}

function nearestOwnerRoot(file: string, roots: readonly string[]): string | undefined {
  return [...roots].sort((left, right) => right.length - left.length).find(root => isPathInside(root, file))
}

function eslintPatternsForPackage(packageRoot: string, targets: readonly string[]): string[] {
  const patterns = targets.flatMap(target => {
    if (isPathInside(target, packageRoot)) return ['.']
    if (!isPathInside(packageRoot, target)) return []
    const path = relative(packageRoot, target).split(sep).join('/')
    return [path || '.']
  })
  return [...new Set(patterns)].sort(compareText)
}

async function safeEslintTargets(projectRoot: string, targetFiles: TargetFiles): Promise<string[]> {
  if (targetFiles.issues.some(issue => issue.kind === 'root-unavailable')) return []
  let physicalRoot: string
  try {
    physicalRoot = await realpath(projectRoot)
  } catch {
    return []
  }
  const rawScopes = targetFiles.scope === undefined
    ? [projectRoot]
    : Array.isArray(targetFiles.scope) ? targetFiles.scope : [targetFiles.scope]
  const scopes = await validateEntries(rawScopes, false)
  if (targetFiles.requestedFiles === undefined) {
    return scopes.map(scope => scope.path)
  }
  const requestedFiles = await validateEntries(targetFiles.requestedFiles, true)
  return requestedFiles
    .filter(file => scopes.some(scope => scope.file ? scope.path === file.path : isPathInside(scope.path, file.path)))
    .map(file => file.path)

  async function validateEntries(
    values: readonly string[],
    requireFile: boolean
  ): Promise<Array<{ path: string; file: boolean }>> {
    const entries: Array<{ path: string; file: boolean }> = []
    for (const value of values) {
      const supplied = isAbsolute(value) ? resolve(value) : resolve(projectRoot, value)
      if (!isPathInside(projectRoot, supplied) || isIgnoredDoctorPath(projectRoot, supplied)) continue
      try {
        const physical = await realpath(supplied)
        if (!isPathInside(physicalRoot, physical) || isIgnoredDoctorPath(physicalRoot, physical)) continue
        const information = await stat(physical)
        if (requireFile && !information.isFile()) continue
        if (!requireFile && !information.isFile() && !information.isDirectory()) continue
        entries.push({ path: supplied, file: information.isFile() })
      } catch {
        // Source discovery records the operational issue; ESLint must not widen the request.
      }
    }
    const stable = new Map(entries.map(entry => [entry.path, entry]))
    return [...stable.values()].sort((left, right) => compareText(left.path, right.path))
  }
}

function isIgnoredDoctorPath(root: string, file: string): boolean {
  const ignored = new Set(['node_modules', 'dist', '.git', '.worktrees', '.nuxt', '.output', 'coverage'])
  return relative(root, file).split(sep).some(segment => ignored.has(segment))
}

function validateProjectEslintOverrides(
  rules: Readonly<Record<string, RuleSeveritySetting>>,
  hostDisabledRuleCodes: ReadonlySet<string>
): void {
  const enabledOverrides = Object.entries(rules)
    .filter(([code, setting]) => code.startsWith('eslint/') && setting !== 'off' && hostDisabledRuleCodes.has(code))
    .map(([code]) => code)
    .sort(compareText)
  if (enabledOverrides.length > 0) {
    throw new Error(
      `Doctor config "rules" cannot enable project ESLint ${enabledOverrides.length === 1 ? 'rule' : 'rules'} disabled by eslint.config.*: ${enabledOverrides.join(', ')}.`
    )
  }
}

function isPathInside(root: string, file: string): boolean {
  const path = relative(root, file)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

function selectTargetSourceExtensions(
  packs: readonly NonNullable<DoctorConfig['rulePacks']>[number][],
  rules: Readonly<Record<string, RuleSeveritySetting>>
): string[] {
  const extensions = new Set<string>()
  for (const pack of packs) {
    if (!pack.rules.some((rule) => isDoctorRuleEnabled(rule, rules))) continue
    for (const extension of pack.sourceExtensions ?? []) extensions.add(extension)
  }
  return [...extensions].sort(compareText)
}

function freezeTargetFiles(target: TargetFiles): TargetFiles {
  return Object.freeze({
    ...target,
    ...(Array.isArray(target.scope) ? { scope: Object.freeze([...target.scope]) } : {}),
    ...(target.requestedFiles
      ? { requestedFiles: Object.freeze([...target.requestedFiles]) }
      : {}),
    files: Object.freeze([...target.files]),
    issues: Object.freeze(target.issues.map((issue) => Object.freeze({ ...issue })))
  }) as TargetFiles
}

function selectComponentLibraryPackages(
  packages: readonly PackageResolution[],
  configuredLibraries: UiLibraryConfig[],
  autoDetect: boolean,
  observedPackageNames: Set<string>
): PackageResolution[] {
  const allPackages = [...packages]
  const discovered = autoDetect
    ? allPackages.filter((item) => item.importRoots.some((root) => observedPackageNames.has(root)))
    : []
  const configured = configuredLibraries.flatMap((configuration) => {
    const exact = allPackages.find((item) => item.dependencyName === configuration.package)
    const installedCanonical = allPackages.find((item) => (
      item.source === 'installed' && item.canonicalName === configuration.package
    ))
    const matched = exact?.source === 'installed'
      ? exact
      : installedCanonical ?? exact
    return matched ? [matched] : []
  })
  const candidates = [...discovered, ...configured]
  const selected = new Map<string, PackageResolution>()

  for (const candidate of candidates) {
    const configuration = configuredLibraries.find((item) => (
      item.package === candidate.dependencyName || item.package === candidate.canonicalName
    ))
    const identity = {
      ...candidate,
      importRoots: [...new Set([
        ...candidate.importRoots,
        ...(configuration?.aliases ?? [])
      ])]
    }
    const key = identity.packageJsonPath ?? identity.dependencyName
    const existing = selected.get(key)
    selected.set(key, existing
      ? {
          ...existing,
          importRoots: [...new Set([...existing.importRoots, ...identity.importRoots])]
        }
      : identity)
  }

  return [...selected.values()].sort((left, right) => (
    compareText(left.canonicalName, right.canonicalName)
    || compareText(left.dependencyName, right.dependencyName)
    || compareText(left.packageJsonPath ?? '', right.packageJsonPath ?? '')
  ))
}

function collectProjectPackages(
  rootInventory: ProjectInventory,
  packageInventories: readonly ProjectInventory[]
): PackageResolution[] {
  const packages = new Map<string, PackageResolution>()
  for (const inventory of [rootInventory, ...packageInventories]) {
    for (const identity of Object.values(inventory.packages)) {
      const key = identity.packageJsonPath
        ?? `${inventory.root}\0${identity.dependencyName}\0${identity.canonicalName}`
      const previous = packages.get(key)
      packages.set(key, previous ? {
        ...previous,
        importRoots: [...new Set([...previous.importRoots, ...identity.importRoots])]
      } : identity)
    }
  }
  return [...packages.values()]
}

const componentRuleCodes = new Set<string>(componentLibraryRuleDefinitions.map(rule => rule.code))

function applyRequiredComponentSkipCoverage(
  coverage: DoctorCoverage,
  skippedChecks: readonly SkippedCheck[]
): void {
  const requiredChecks = skippedChecks.filter(check => check.required && componentRuleCodes.has(check.ruleCode))
  if (requiredChecks.length === 0) return

  for (const library of coverage.componentLibraries) {
    const codes = new Set<string>()
    const evidence: EvidenceLocation[] = []
    for (const check of requiredChecks) {
      if (!check.package || !isSamePackage(check.package, library.package)) continue
      codes.add(check.ruleCode)
      for (const item of check.evidence) {
        evidence.push(item.kind === 'component-contract'
          ? { ...item, message: 'Installed component contract evidence consulted for this check.' }
          : item)
      }
    }
    if (!codes.size) continue
    if (library.status === 'complete') library.status = 'partial'
    library.problems.push({
      code: 'component-library-contracts-partial',
      message: `Required component checks could not run with the available source and installed contract evidence: ${[...codes].sort(compareText).join(', ')}.`,
      evidence: evidence.sort(compareEvidence)
    })
  }

  if (coverage.status === 'complete') coverage.status = 'partial'
}

function isSamePackage(left: PackageResolution, right: PackageResolution): boolean {
  if (left.packageJsonPath && right.packageJsonPath) {
    return left.packageJsonPath === right.packageJsonPath
  }
  return left.dependencyName === right.dependencyName
    && left.canonicalName === right.canonicalName
}

function stabilizeDiagnostics(
  diagnostics: readonly Diagnostic[],
  ruleOrder: ReadonlyMap<string, number>
): Diagnostic[] {
  return diagnostics
    .map((diagnostic) => ({
      ...diagnostic,
      evidence: stabilizeEvidence(diagnostic.evidence)
    }))
    .sort((left, right) => {
      const leftLocation = primaryDiagnosticLocation(left)
      const rightLocation = primaryDiagnosticLocation(right)
      return compareText(left.file ?? leftLocation.file ?? '', right.file ?? rightLocation.file ?? '')
        || (leftLocation.line ?? 0) - (rightLocation.line ?? 0)
        || (leftLocation.column ?? 0) - (rightLocation.column ?? 0)
        || (ruleOrder.get(left.code) ?? Number.MAX_SAFE_INTEGER)
          - (ruleOrder.get(right.code) ?? Number.MAX_SAFE_INTEGER)
        || compareText(left.code, right.code)
        || compareText(left.message, right.message)
        || compareText(left.severity, right.severity)
        || compareText(left.confidence, right.confidence)
        || compareText(stableSerialize(left.evidence), stableSerialize(right.evidence))
        || compareText(stableSerialize(left.fixes), stableSerialize(right.fixes))
        || compareText(left.domain ?? '', right.domain ?? '')
        || compareText(stableSerialize(left.tags ?? []), stableSerialize(right.tags ?? []))
        || compareText(left.rulePack ?? '', right.rulePack ?? '')
    })
}

function stabilizeSkippedChecks(
  checks: readonly SkippedCheck[],
  ruleOrder: ReadonlyMap<string, number>,
  cache?: ComponentCheckCache
): SkippedCheck[] {
  const sortedSkips = cache && (cache.sortedSkips ??= new WeakMap())
  // A single package can account for thousands of skips. Compute tie-breakers
  // only for actual ties and never serialize the same snapshot twice.
  const keys = new Map<object, string>()
  function key(value: object | undefined) {
    if (!value) return 'null'
    const cached = keys.get(value)
    if (cached !== undefined) return cached
    const serialized = stableSerialize(value)
    keys.set(value, serialized)
    return serialized
  }
  const groups = new Map<string, SkippedCheck[]>()
  for (const check of checks) {
    const file = check.file ?? ''
    let group = groups.get(file)
    if (!group) {
      group = []
      groups.set(file, group)
    }
    group.push(check)
  }
  const sorted: SkippedCheck[] = []
  for (const file of [...groups.keys()].sort(compareText)) {
    const input = groups.get(file)!
    // Only built-in component skips have immutable identities and fixed catalog
    // order. Never reuse a mutable extension's evidence, even on the same file.
    const first = input[0]!
    const hit = sortedSkips?.get(first)
    if (hit && hit.input.length === input.length && input.every((check, i) => check === hit.input[i])) {
      for (const check of hit.sorted) sorted.push(check)
      continue
    }
    const reusable = sortedSkips && input.every(check => componentRuleCodes.has(check.ruleCode))
    const group = reusable ? input.slice() : input
    for (let i = 0; i < group.length; i++) {
      const check = group[i]!
      const evidence = check.evidence
      if (evidence.length === 2 && compareEvidence(evidence[0]!, evidence[1]!) > 0) {
        group[i] = { ...check, evidence: [evidence[1]!, evidence[0]!] }
      } else if (evidence.length > 2) {
        group[i] = { ...check, evidence: stabilizeEvidence(evidence) }
      }
    }
    group.sort((left, right) => (
      compareText(left.package?.canonicalName ?? '', right.package?.canonicalName ?? '')
      || compareText(left.package?.dependencyName ?? '', right.package?.dependencyName ?? '')
      || (left.package === right.package ? 0 : compareText(key(left.package), key(right.package)))
      || (ruleOrder.get(left.ruleCode) ?? Number.MAX_SAFE_INTEGER)
        - (ruleOrder.get(right.ruleCode) ?? Number.MAX_SAFE_INTEGER)
      || compareText(left.ruleCode, right.ruleCode)
      || Number(left.required) - Number(right.required)
      || compareText(left.reason, right.reason)
      || compareEvidenceKeys(left.evidence, right.evidence, key)
    ))
    if (reusable) sortedSkips.set(first, { input, sorted: group })
    for (const check of group) sorted.push(check)
    keys.clear()
  }
  return sorted
}

// A repeated contract followed by a source location usually differs only at
// the line. Preserve canonical JSON ordering (10 before 2, 1 before 10).
function compareEvidenceKeys(
  left: EvidenceLocation[], right: EvidenceLocation[], key: (value: object) => string
): number {
  if (left.length === 2 && right.length === 2) {
    const a = left[1]!
    const b = right[1]!
    if (a.line !== b.line && a.file === b.file && a.kind === b.kind
      && isLineEvidence(a) && isLineEvidence(b) && compareEvidence(left[0]!, right[0]!) === 0) {
      return compareText(`${a.line},`, `${b.line},`)
    }
  }
  return compareText(key(left), key(right))
}

function isLineEvidence(item: EvidenceLocation): boolean {
  if (!Number.isSafeInteger(item.line) || typeof item.message !== 'string') return false
  for (const field in item) {
    if (field !== 'file' && field !== 'kind' && field !== 'line' && field !== 'message') return false
  }
  return Object.hasOwn(item, 'line') && Object.hasOwn(item, 'message') && Object.hasOwn(item, 'kind') && Object.hasOwn(item, 'file')
}

function stabilizeEvidence(evidence: readonly EvidenceLocation[]): EvidenceLocation[] {
  return [...evidence].sort(compareEvidence)
}

function compareEvidence(left: EvidenceLocation, right: EvidenceLocation): number {
  return compareText(left.kind, right.kind)
    || compareText(left.file ?? '', right.file ?? '')
    || (left.line ?? 0) - (right.line ?? 0)
    || (left.column ?? 0) - (right.column ?? 0)
    || compareText(left.message ?? '', right.message ?? '')
    || compareEvidenceTie(left, right)
}

function compareEvidenceTie(left: EvidenceLocation, right: EvidenceLocation): number {
  if (left === right) return 0
  // The common case is repeated contract evidence with identical scalar fields.
  for (const field in left) {
    if (!Object.hasOwn(left, field)) continue
    const key = field as keyof EvidenceLocation
    if (!Object.hasOwn(right, key) || left[key] !== right[key]) return compareText(stableSerialize(left), stableSerialize(right))
  }
  for (const field in right) {
    if (Object.hasOwn(right, field) && !Object.hasOwn(left, field)) return compareText(stableSerialize(left), stableSerialize(right))
  }
  return 0
}

function primaryDiagnosticLocation(diagnostic: Diagnostic): EvidenceLocation {
  return diagnostic.evidence.find((evidence) => evidence.file === diagnostic.file)
    ?? diagnostic.evidence[0]
    ?? {}
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  if (value && typeof value === 'object') {
    let result = '{'
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key]
      if (item === undefined) continue
      if (result.length > 1) result += ','
      result += `${JSON.stringify(key)}:${stableSerialize(item)}`
    }
    return result + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

async function measurePhase<T>(
  context: DoctorRunGenerationContext | undefined,
  name: Parameters<NonNullable<DoctorRunGenerationContext['recordPhase']>>[0],
  run: () => T | Promise<T>
): Promise<T> {
  if (!context?.recordPhase) return run()
  const startedAt = performance.now()
  try {
    return await run()
  } finally {
    context.recordPhase?.(name, performance.now() - startedAt, process.memoryUsage().rss)
  }
}
