import { createProjectInventory, isVueDoctorCacheDisabled } from '@daguanren21/vue-doctor-core'
import type {
  ProjectApplicationContext,
  ProjectContext,
  ProjectContextIssue,
  ProjectInventory,
  ProjectPackageContext
} from '@daguanren21/vue-doctor-core'
import {
  analyzeProjectModuleContext,
  readProjectAliases,
  matchProjectAlias,
  type ProjectAlias,
  type SourceApplicationFact,
  type SourceGlobImport,
  type SourceModuleContext,
  type TargetFiles,
  type VueGlobalPluginUsage,
  type VueScriptHandoff,
  type VueSourceUsageReport
} from '@daguanren21/vue-doctor-source'
import { access, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import pMap from 'p-map'
import { escapePath, glob } from 'tinyglobby'
import { indexTargetPackages, isFrameworkComponentUsage } from './framework-components.js'
import { createSourceCacheWriter, readSourceCache, sourceKeyFor } from './source-analysis.js'
import { generationSnapshot, parallelLimits, type DoctorSourceWorkspace, type EntryWorkload, type TargetReads } from './source-workspace.js'

const moduleExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue'] as const
const ignoredDirectories = new Set([
  '.git', '.nuxt', '.output', '.vite', 'coverage', 'dist', 'build', 'node_modules'
])

export interface BuildProjectContextOptions {
  root: string
  rootInventory?: ProjectInventory
  fuseVue?: boolean
  targetFiles: TargetFiles
  includePackages?: readonly string[]
  workspace?: DoctorSourceWorkspace
  targetReads?: TargetReads
  scriptHandoff?: VueScriptHandoff
}

export interface BuiltProjectContext {
  projectContext: ProjectContext
  /** Own properties are retained even when a package has no usable Vue version. */
  vueVersions: Record<string, string | undefined>
  applicationIds: Record<string, string | undefined>
  globalPlugins: VueGlobalPluginUsage[]
}

interface PackageGroup {
  root: string
  targets: string[]
  inventory: ProjectInventory
}

interface EntryGraph {
  files: Set<string>
  adjacency: Map<string, string[]>
  eagerAdjacency: Map<string, string[]>
  applications: SourceApplicationFact[]
  resolvedImports: Map<string, Map<string, string>>
  constructorPlugins: Map<string, NonNullable<SourceModuleContext['vueConstructorPlugins']>>
}

interface EntryCandidate {
  file: string
  trusted: boolean
}

interface DirectoryIndex {
  regularFiles: Set<string>
  names: Map<string, Set<string>>
}

/** Resolution evidence is scoped to one package in one build, never to the session. */
interface EntryLookup {
  modules: Map<string, SourceModuleContext>
  physicalRoot?: string
  workload?: EntryWorkload
  targets?: Set<string>
  targetReads?: TargetReads
  index: DirectoryIndex
  resolutions: Map<string, string | undefined>
  checkedDirectories: Set<string>
  workspace?: DoctorSourceWorkspace
  scriptHandoff?: VueScriptHandoff
}

export async function buildProjectContext(options: BuildProjectContextOptions): Promise<BuiltProjectContext> {
  const root = resolve(options.root)
  const issues: ProjectContextIssue[] = []
  const groupedTargets = await groupTargetsByPackage(root, options.targetFiles.files)
  const groups: PackageGroup[] = []

  for (const [packageRoot, targets] of [...groupedTargets].sort(([left], [right]) => compareText(left, right))) {
    let inventory: ProjectInventory
    try {
      inventory = options.rootInventory?.root === packageRoot
        ? options.rootInventory
        : await createProjectInventory({ root: packageRoot, includePackages: [...(options.includePackages ?? [])] })
    } catch (error) {
      inventory = { root: packageRoot, packages: {} }
      issues.push({
        code: 'package-resolution-failed',
        file: join(packageRoot, 'package.json'),
        message: `Package inventory could not be resolved: ${errorMessage(error)}`,
        targetFiles: [...targets]
      })
    }
    groups.push({ root: packageRoot, targets: [...targets].sort(compareText), inventory })
  }

  const applications: ProjectApplicationContext[] = []
  const files = new Set<string>()
  const applicationIds: Record<string, string | undefined> = {}
  const vueVersions: Record<string, string | undefined> = {}

  for (const group of groups) {
    const vueVersion = group.inventory.vue?.installedVersion ?? group.inventory.vue?.declaredVersion
    for (const target of group.targets) vueVersions[target] = vueVersion
    const index: DirectoryIndex = { regularFiles: new Set(), names: new Map() }
    const candidates = await discoverEntryCandidates(group.root, issues, group.targets, index)
    const writer = options.fuseVue && options.targetReads && !isVueDoctorCacheDisabled()
      ? createSourceCacheWriter(undefined, 'graph')
      : undefined
    let graph: EntryGraph
    try {
      graph = await readEntryGraph(group, candidates, issues, options, index, writer)
    } finally {
      await writer?.finish()
    }
    for (const file of graph.files) files.add(file)
    const packageApplications = materializeApplications(root, group, graph, issues)
    applications.push(...packageApplications)
    assignApplicationsToTargets(group.targets, packageApplications, applicationIds)
  }

  const packages: ProjectPackageContext[] = groups.map((group) => ({
    root: group.root,
    inventory: group.inventory,
    targetFiles: group.targets
  }))
  const stableApplications = applications.sort((left, right) => compareText(left.id, right.id))
  const globalPlugins = stableApplications.flatMap((application) => application.plugins.map((plugin) => ({
    ...plugin,
    applicationId: application.id
  })))

  return {
    projectContext: {
      root,
      packages,
      applications: stableApplications,
      files: [...files].sort(compareText),
      issues: stabilizeIssues(issues)
    },
    vueVersions,
    applicationIds,
    globalPlugins
  }
}

/** Attach app identity without widening the diagnostic target set. */
export function contextualizeSourceUsage(
  built: BuiltProjectContext,
  source: VueSourceUsageReport,
  owners = indexTargetPackages(built.projectContext)
): VueSourceUsageReport {
  const components = source.components.map((usage) => {
    const applicationId = built.applicationIds[usage.file]
    return applicationId ? { ...usage, applicationId } : usage
  })
  const relevantUnownedFiles = [...new Set(components
    .filter((usage) => usage.origin === undefined && usage.applicationId === undefined
      && !isFrameworkComponentUsage(usage, owners.get(usage.file)))
    .map((usage) => usage.file))]
  const ownershipIssues = relevantUnownedFiles.map((file): ProjectContextIssue => {
    const roots = built.projectContext.applications.filter((application) => application.rootComponentFiles.includes(file))
    const candidates = roots.length > 0
      ? roots
      : built.projectContext.applications.filter((application) => application.reachableFiles.includes(file))
    return candidates.length > 1
      ? {
          code: 'application-ownership-ambiguous',
          file,
          message: `Target belongs to multiple Vue applications: ${candidates.map((item) => item.id).sort(compareText).join(', ')}.`,
          targetFiles: [file]
        }
      : {
          code: 'application-ownership-unavailable',
          file,
          message: 'Global component usage could not be associated with a statically verified Vue application.',
          targetFiles: [file]
        }
  })
  built.projectContext.issues = stabilizeIssues([
    ...built.projectContext.issues,
    ...ownershipIssues
  ])
  return {
    ...source,
    components,
    globalPlugins: built.globalPlugins
  }
}

async function groupTargetsByPackage(root: string, targets: readonly string[]): Promise<Map<string, string[]>> {
  // Package boundaries can change between runs. Share ancestor probes only within this discovery.
  const owners = new Map<string, Promise<string>>()
  function owner(directory: string): Promise<string> {
    const known = owners.get(directory)
    if (known) return known
    if (directory === root || !isInside(root, directory)) return Promise.resolve(root)
    const pending = exists(join(directory, 'package.json')).then(found => found ? directory : owner(dirname(directory)))
    owners.set(directory, pending)
    return pending
  }
  const directories = [...new Set(targets.map(target => dirname(target)))]
  const roots = await pMap(directories, owner, { concurrency: 32 })
  const byDirectory = new Map(directories.map((dir, index) => [dir, roots[index]!]))
  const groups = new Map<string, string[]>()
  for (const target of targets) {
    const packageRoot = byDirectory.get(dirname(target))!
    const existing = groups.get(packageRoot)
    if (existing) existing.push(target)
    else groups.set(packageRoot, [target])
  }
  return groups
}

async function discoverEntryCandidates(
  packageRoot: string,
  issues: ProjectContextIssue[],
  targets: readonly string[],
  index: DirectoryIndex
): Promise<EntryCandidate[]> {
  const candidates = new Map<string, boolean>()
  const addCandidate = (file: string, trusted: boolean) => {
    candidates.set(file, Boolean(candidates.get(file)) || trusted)
  }
  const htmlFiles: string[] = []
  const directories = [packageRoot]
  const visit = async (directory: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (directory !== packageRoot && await exists(join(directory, 'package.json'))) return
      issues.push({
        code: 'entry-discovery-failed',
        file: directory,
        message: `Entry directory could not be read: ${errorMessage(error)}`
      })
      return
    }
    const names = new Set(entries.map(entry => entry.name.normalize('NFC').toLowerCase()))
    if (directory !== packageRoot && names.has('package.json') && await exists(join(directory, 'package.json'))) return
    index.names.set(directory, names)
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name) && !entry.name.startsWith('.')) directories.push(path)
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (entry.isFile()) index.regularFiles.add(path)
        if (/^main\.(?:[cm]?[jt]sx?)$/i.test(entry.name)) {
          const parent = dirname(path)
          addCandidate(path, parent === packageRoot || parent === join(packageRoot, 'src'))
        }
        if (entry.name === 'index.html') htmlFiles.push(path)
      }
    }
  }
  for (let cursor = 0; cursor < directories.length;) {
    const batch = directories.slice(cursor, cursor + 32)
    cursor += batch.length
    await Promise.all(batch.map(visit))
  }

  for (const conventional of [
    ...moduleExtensions.flatMap((extension) => [
      join(packageRoot, `index${extension}`),
      join(packageRoot, 'src', `index${extension}`)
    ])
  ]) if (await isFile(conventional)) addCandidate(conventional, true)

  try {
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as Record<string, unknown>
    for (const field of ['source', 'module', 'main']) {
      const value = manifest[field]
      if (typeof value !== 'string' || !isProjectSpecifier(value)) continue
      const resolved = await resolveModuleSpecifier(join(packageRoot, 'package.json'), value, packageRoot)
      if (resolved) addCandidate(resolved, true)
    }
  } catch {
    // Inventory records malformed package manifests; missing manifests are valid roots.
  }

  for (const htmlFile of htmlFiles) {
    const trusted = htmlFile === join(packageRoot, 'index.html') || targets.includes(htmlFile)
    try {
      const html = await readFile(htmlFile, 'utf8')
      for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
        const attributes = match[1] ?? ''
        if (!/\btype\s*=\s*["']module["']/i.test(attributes)) continue
        const specifier = attributes.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]?.trim()
        if (!specifier || /^(?:https?:)?\/\//i.test(specifier)) continue
        const resolved = await resolveModuleSpecifier(htmlFile, specifier, packageRoot)
        if (resolved) addCandidate(resolved, trusted)
        else if (trusted) issues.push({
          code: 'entry-import-unresolved',
          file: htmlFile,
          message: `Vite module entry ${specifier} could not be resolved.`
        })
      }
    } catch (error) {
      if (trusted) issues.push({
        code: 'entry-discovery-failed',
        file: htmlFile,
        message: `Vite HTML entry could not be read: ${errorMessage(error)}`
      })
    }
  }
  return [...candidates]
    .map(([file, trusted]) => ({ file, trusted }))
    .sort((left, right) => compareText(left.file, right.file))
}

async function readEntryGraph(
  group: PackageGroup,
  candidates: readonly EntryCandidate[],
  issues: ProjectContextIssue[],
  { workspace, scriptHandoff, targetReads, fuseVue }: BuildProjectContextOptions,
  index: DirectoryIndex,
  writer?: ReturnType<typeof createSourceCacheWriter>
): Promise<EntryGraph> {
  let aliases: ProjectAlias[] = []
  try {
    aliases = await readProjectAliases(group.root, async (file) => {
      if (!await exists(file)) return undefined
      if (!await isSafeProjectPath(group.root, file)) throw new Error(`Alias configuration ${file} is outside its consuming package.`)
      return readFile(file, 'utf8')
    })
  } catch (error) {
    issues.push({ code: 'entry-import-unresolved', file: group.root, message: errorMessage(error) })
  }
  const graph: EntryGraph = {
    files: new Set(),
    adjacency: new Map(),
    eagerAdjacency: new Map(),
    applications: [],
    resolvedImports: new Map(),
    constructorPlugins: new Map()
  }
  const limits = parallelLimits()
  const lookup: EntryLookup = {
    modules: new Map(), resolutions: new Map(), checkedDirectories: new Set(), workspace, scriptHandoff, index,
    physicalRoot: candidates.length ? await realpath(group.root).catch(() => undefined) : undefined,
    targets: targetReads && candidates.length ? new Set(group.targets) : undefined,
    targetReads,
    workload: group.targets.length >= limits.files ? {
      pendingBytes: 0, minBytes: limits.bytes, access: generationSnapshot,
      ...(fuseVue ? { vue: {
        vueVersion: group.inventory.vue?.installedVersion ?? group.inventory.vue?.declaredVersion,
        readSourceCache, sourceKeyFor, writer
      } } : {})
    } : undefined
  }
  // Discovery descended only through directories without nested manifests.
  // A different physical path (including symlinks) still needs its own proof.
  for (const directory of index.names.keys()) lookup.checkedDirectories.add(`${group.root}\0${directory}`)
  for (const candidate of candidates) {
    const candidateIssues: ProjectContextIssue[] = []
    const candidateGraph = await readEntryCandidateGraph(group, candidate.file, candidateIssues, aliases, lookup)
    const relevant = candidate.trusted
      || candidateGraph.applications.length > 0
      || group.targets.some((target) => candidateGraph.files.has(target))
    if (!relevant) continue
    for (const file of candidateGraph.files) graph.files.add(file)
    for (const [file, imports] of candidateGraph.adjacency) {
      const previous = graph.adjacency.get(file)
      graph.adjacency.set(file, previous ? [...new Set([...previous, ...imports])].sort(compareText) : imports)
    }
    graph.applications.push(...candidateGraph.applications)
    for (const [file, imports] of candidateGraph.resolvedImports) graph.resolvedImports.set(file, imports)
    for (const [file, plugins] of candidateGraph.constructorPlugins) graph.constructorPlugins.set(file, plugins)
    for (const [file, imports] of candidateGraph.eagerAdjacency) graph.eagerAdjacency.set(file, imports)
    issues.push(...candidateIssues)
  }
  return graph
}

async function readEntryCandidateGraph(
  group: PackageGroup,
  candidate: string,
  issues: ProjectContextIssue[],
  aliases: readonly ProjectAlias[],
  lookup: EntryLookup
): Promise<EntryGraph> {
  const { modules, workspace } = lookup
  const files = new Set<string>()
  const adjacency = new Map<string, string[]>()
  const eagerAdjacency = new Map<string, string[]>()
  const applications: SourceApplicationFact[] = []
  const resolvedSpecifiers = new Map<string, Map<string, string>>()
  const constructorPlugins = new Map<string, NonNullable<SourceModuleContext['vueConstructorPlugins']>>()
  const pending = [candidate]
  const scheduled = new Set(pending)
  function schedule(file: string) {
    if (scheduled.has(file)) return
    scheduled.add(file)
    pending.push(file)
  }
  const vueImportRoots = group.inventory.vue?.importRoots ?? ['vue']
  const { physicalRoot } = lookup

  // Validate each physical path before reading. Resolve a bounded frontier concurrently,
  // then consume it in BFS order so application and plugin precedence stays deterministic.
  const load = async (file: string) => {
    if (!physicalRoot || !await isSafeProjectPath(group.root, file, lookup.checkedDirectories, physicalRoot)) {
      return { code: 'entry-discovery-failed' as const, file, message: 'Entry candidate resolves outside its consuming package.' }
    }
    const existing = modules.get(file)
    if (existing) return existing
    try {
      if (workspace && lookup.targetReads && lookup.targets?.has(file)) {
        // Keep the logical path, hash and UTF-8 status together. A failed read
        // must also be seen by the diagnostic pass, not retried mid-snapshot.
        let read = lookup.targetReads.get(file)
        if (!read) {
          read = workspace.read(file)
          lookup.targetReads.set(file, read)
        }
        const fact = await read
        const context = await workspace.analyzeEntry(file, fact, vueImportRoots, lookup.scriptHandoff, lookup.workload)
        // Source scanning uses the default Vue root and needs detailed parser
        // errors. Alias-aware and failed parses must take the normal path.
        if (!file.endsWith('.vue') && !file.endsWith('.tsx') && !context.errors.length
          && vueImportRoots.length === 1 && vueImportRoots[0] === 'vue') {
          fact.scriptContext = context
        }
        return context
      }
      const source = await readFile(file, 'utf8')
      return workspace
        ? await workspace.analyzeEntry(file, source, vueImportRoots, lookup.scriptHandoff, lookup.workload)
        : analyzeProjectModuleContext(file, source, { vueImportRoots })
    } catch (error) {
      return { code: 'entry-parse-failed' as const, file, message: `Entry module could not be read: ${errorMessage(error)}` }
    }
  }

  // Refill as each ordered result is consumed instead of waiting for the
  // slowest parse in every wave. Only the consumer mutates graph state.
  const frontier: ReturnType<typeof load>[] = []
  let next = 0
  for (let cursor = 0; cursor < pending.length; cursor++) {
    while (next < pending.length && frontier.length < 32) frontier.push(load(pending[next++]!))
    const context = await frontier.shift()!
    const file = pending[cursor]!
    if ('code' in context) {
      if (context.code === 'entry-parse-failed') files.add(file)
      issues.push(context)
      continue
    }
    files.add(file)
    modules.set(file, context)
    for (const error of context.errors) {
      issues.push({ code: 'entry-parse-failed', file, message: `Entry module could not be parsed: ${error}` })
    }
    for (const message of context.unresolvedImports) {
      issues.push({ code: 'entry-import-unresolved', file, message })
    }
    applications.push(...context.applications)
    if (context.vueConstructorPlugins?.length) constructorPlugins.set(file, context.vueConstructorPlugins)
    if (!context.imports.length && !context.globImports?.length) continue
    // Only app declarations resolve a root component by its original specifier.
    const importsBySpecifier = context.applications.length ? new Map<string, string>() : undefined
    if (importsBySpecifier) resolvedSpecifiers.set(file, importsBySpecifier)
    const eagerImports = context.eagerImports?.length ? new Set(context.eagerImports) : undefined
    const resolvedEagerImports: string[] = []
    const resolvedImports: string[] = []
    for (const specifier of context.imports) {
      if (unsupportedContextExtension(specifier)) continue
      const aliasTargets = matchProjectAlias(stripQuery(specifier), aliases)
      if (aliasTargets === undefined && isUnknownAlias(specifier)) {
        issues.push({
          code: 'entry-import-unresolved',
          file,
          message: `Import alias ${specifier} has no explicit trusted resolution evidence.`
        })
        continue
      }
      if (aliasTargets === undefined && !isProjectSpecifier(specifier)) continue
      let resolved: string | undefined
      if (aliasTargets !== undefined) {
        for (const target of aliasTargets) {
          resolved = await resolveModuleBase(target, group.root, lookup)
          if (resolved) break
        }
      } else {
        resolved = await resolveModuleSpecifier(file, specifier, group.root, lookup)
      }
      if (!resolved) {
        issues.push({
          code: 'entry-import-unresolved',
          file,
          message: `Project import ${specifier} could not be resolved.`
        })
        continue
      }
      resolvedImports.push(resolved)
      importsBySpecifier?.set(specifier, resolved)
      if (eagerImports?.has(specifier)) resolvedEagerImports.push(resolved)
      schedule(resolved)
    }
    for (const globImport of context.globImports ?? []) {
      try {
        const matches = await resolveGlobImport(file, globImport, group.root, aliases, lookup)
        for (const resolved of matches) {
          resolvedImports.push(resolved)
          if (globImport.eager) resolvedEagerImports.push(resolved)
          schedule(resolved)
        }
      } catch (error) {
        issues.push({ code: 'entry-import-unresolved', file, message: errorMessage(error) })
      }
    }
    if (resolvedImports.length) adjacency.set(file, [...new Set(resolvedImports)].sort(compareText))
    if (resolvedEagerImports.length) {
      eagerAdjacency.set(file, resolvedEagerImports.length === resolvedImports.length
        ? adjacency.get(file)!
        : [...new Set(resolvedEagerImports)].sort(compareText))
    }
  }

  return { files, adjacency, eagerAdjacency, applications, resolvedImports: resolvedSpecifiers, constructorPlugins }
}

function materializeApplications(
  projectRoot: string,
  group: PackageGroup,
  graph: EntryGraph,
  issues: ProjectContextIssue[]
): ProjectApplicationContext[] {
  const applications = new Map<string, ProjectApplicationContext>()
  for (const fact of graph.applications) {
    const packageIdentity = relative(projectRoot, group.root).split(sep).join('/') || '.'
    const id = `${packageIdentity}:${relative(group.root, fact.file).split(sep).join('/')}#${fact.appLocalName}`
    const rootComponent = fact.rootComponentImport
      ? graph.resolvedImports.get(fact.file)?.get(fact.rootComponentImport)
      : undefined
    if (fact.rootComponentImport && !rootComponent) {
      issues.push({
        code: 'entry-import-unresolved',
        file: fact.file,
        message: `Vue root component ${fact.rootComponentImport} could not be associated with the entry graph.`
      })
    }
    const reachableFiles = rootComponent && fact.framework !== 'vue2.7'
      ? [...collectReachable(rootComponent, graph.adjacency), fact.file]
      : collectReachable(fact.file, graph.adjacency)
    const constructorPlugins = fact.framework === 'vue2.7' && fact.vueConstructorImport
      ? [...collectReachable(fact.file, graph.eagerAdjacency)].flatMap((file) => (graph.constructorPlugins.get(file) ?? [])
        .filter((registration) => registration.constructorImport === fact.vueConstructorImport)
        .flatMap((registration) => registration.plugins))
      : []
    const next: ProjectApplicationContext = {
      id,
      entryFile: fact.file,
      packageRoot: group.root,
      framework: fact.framework,
      rootComponentFiles: rootComponent ? [rootComponent] : [],
      reachableFiles: [...new Set(reachableFiles)].sort(compareText),
      plugins: deduplicatePlugins([...fact.plugins, ...constructorPlugins])
    }
    const previous = applications.get(id)
    applications.set(id, previous ? {
      ...previous,
      rootComponentFiles: [...new Set([...previous.rootComponentFiles, ...next.rootComponentFiles])].sort(compareText),
      reachableFiles: [...new Set([...previous.reachableFiles, ...next.reachableFiles])].sort(compareText),
      plugins: deduplicatePlugins([...previous.plugins, ...next.plugins])
    } : next)
  }
  return [...applications.values()]
}

function assignApplicationsToTargets(
  targets: readonly string[],
  applications: readonly ProjectApplicationContext[],
  applicationIds: Record<string, string | undefined>
): void {
  const roots = new Map<string, string | undefined>()
  const reachable = new Map<string, string | undefined>()
  for (const app of applications) {
    for (const file of app.rootComponentFiles) roots.set(file, roots.has(file) ? undefined : app.id)
    for (const file of app.reachableFiles) reachable.set(file, reachable.has(file) ? undefined : app.id)
  }
  for (const target of targets) {
    // Multiple explicit roots are ambiguous, not a reason to fall back to a reachable app.
    applicationIds[target] = roots.has(target) ? roots.get(target) : reachable.get(target)
  }
}

function collectReachable(start: string, adjacency: ReadonlyMap<string, readonly string[]>): Set<string> {
  const reachable = new Set<string>()
  const pending = [start]
  while (pending.length > 0) {
    const file = pending.pop()!
    if (reachable.has(file)) continue
    reachable.add(file)
    pending.push(...(adjacency.get(file) ?? []))
  }
  return reachable
}

async function resolveGlobImport(
  importer: string,
  globImport: SourceGlobImport,
  packageRoot: string,
  aliases: readonly ProjectAlias[],
  lookup: EntryLookup
): Promise<string[]> {
  const patterns: string[] = []
  for (const raw of globImport.patterns) {
    const negative = raw.startsWith('!')
    const specifier = negative ? raw.slice(1) : raw
    if (!specifier || /[\\\0]/.test(specifier)) throw new Error(`Unsupported import.meta.glob pattern ${raw}.`)
    let dynamicDirectory = false
    for (const segment of specifier.split('/')) {
      if (dynamicDirectory && (segment === '.' || segment === '')) {
        throw new Error(`Glob pattern ${raw} requires mode-dependent dynamic-directory normalization.`)
      }
      if (/[*?[\]{}()!]/.test(segment)) dynamicDirectory = true
    }
    const targets = matchProjectAlias(specifier, aliases)
    // Ordered TS path fallbacks are not equivalent to a bundler glob alias.
    if (targets && targets.length !== 1) throw new Error(`Glob alias ${specifier} does not have one trusted target.`)
    if (!targets && !isProjectSpecifier(specifier)) throw new Error(`Glob alias ${specifier} has no explicit trusted resolution evidence.`)
    const target = targets?.[0] ?? (specifier.startsWith('/')
      ? join(packageRoot, specifier.slice(1))
      : join(dirname(importer), specifier))
    if (!isInside(packageRoot, target) || specifier.split('/').some((part, index, parts) => (
      part === '..' && parts.slice(0, index).some(segment => /[*?[\]{}()!]/.test(segment))
    ))) throw new Error(`Glob pattern ${raw} is outside its consuming package or traverses a dynamic directory.`)
    // Resolution adds literal directories; only the unchanged caller suffix is glob syntax.
    const normalizedTarget = target.split(sep).join('/')
    let suffixLength = 0
    while (suffixLength < Math.min(normalizedTarget.length, specifier.length)
      && normalizedTarget[normalizedTarget.length - suffixLength - 1] === specifier[specifier.length - suffixLength - 1]) suffixLength++
    const boundary = normalizedTarget.length - suffixLength
    const pattern = escapePath(normalizedTarget.slice(0, boundary)) + normalizedTarget.slice(boundary)
    patterns.push(`${negative ? '!' : ''}${pattern}`)
  }
  if (!patterns.some(pattern => !pattern.startsWith('!'))) return []
  const matches = await glob(patterns, {
    cwd: packageRoot,
    absolute: true,
    onlyFiles: true,
    expandDirectories: false,
    extglob: false,
    followSymbolicLinks: false,
    ignore: [...ignoredDirectories].map(directory => `**/${directory}/**`)
  })
  const resolved: string[] = []
  for (const file of matches.sort(compareText)) {
    if (unsupportedContextExtension(file) || /\.d\.[cm]?ts$/.test(file)) continue
    if (!await isSafeProjectPath(packageRoot, file, lookup.checkedDirectories, lookup.physicalRoot)) continue
    resolved.push(file)
  }
  return resolved
}

async function resolveModuleSpecifier(
  fromFile: string,
  rawSpecifier: string,
  packageRoot: string,
  lookup?: EntryLookup
): Promise<string | undefined> {
  const specifier = stripQuery(rawSpecifier)
  const base = isAbsolute(specifier)
    ? specifier.startsWith('/') && !specifier.startsWith(packageRoot)
      ? resolve(packageRoot, `.${specifier}`)
      : specifier
    : resolve(dirname(fromFile), specifier)
  return resolveModuleBase(base, packageRoot, lookup)
}

function* moduleCandidates(base: string) {
  yield base
  if (extname(base)) return
  for (const extension of moduleExtensions) yield `${base}${extension}`
  for (const extension of moduleExtensions) yield join(base, `index${extension}`)
}

async function resolveModuleBase(
  base: string,
  packageRoot: string,
  lookup?: EntryLookup
): Promise<string | undefined> {
  const resolutions = lookup?.resolutions
  if (resolutions?.has(base)) return resolutions.get(base)
  if (!isInside(packageRoot, base)) return undefined
  for (const candidate of moduleCandidates(base)) {
    // Discovery visited only real directories within this package, excluding nested packages.
    // Symlinks and undiscovered paths still need full resolution. All reads recheck realpath.
    if (lookup?.index.regularFiles.has(candidate)) {
      lookup.resolutions.set(base, candidate)
      return candidate
    }
    // A listing proves absence only in a directory actually visited in this
    // build. Case/Unicode variants and symlinks still go through the OS.
    if (lookup) {
      if (lookup.index.names.has(candidate)) continue
      const parent = dirname(candidate)
      const names = lookup.index.names.get(parent)
      if (names && !names.has(basename(candidate).normalize('NFC').toLowerCase())) continue
    }
    if (await isFile(candidate) && await isSafeProjectPath(packageRoot, candidate, lookup?.checkedDirectories, lookup?.physicalRoot)) {
      resolutions?.set(base, candidate)
      return candidate
    }
  }
  resolutions?.set(base, undefined)
  return undefined
}


function isProjectSpecifier(specifier: string): boolean {
  return specifier.startsWith('.') || specifier.startsWith('/')
}

function isUnknownAlias(specifier: string): boolean {
  return specifier.startsWith('#') || specifier.startsWith('@/') || specifier.startsWith('~/')
}

function unsupportedContextExtension(specifier: string): boolean {
  const extension = extname(stripQuery(specifier)).toLowerCase()
  return Boolean(extension && !moduleExtensions.includes(extension as typeof moduleExtensions[number]))
}

function stripQuery(specifier: string): string {
  const queryStart = specifier.search(/[?]|(?!^)#/)
  return queryStart < 0 ? specifier : specifier.slice(0, queryStart)
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isSafeProjectPath(
  root: string, candidate: string, checkedDirectories?: Set<string>, resolvedRoot?: string
): Promise<boolean> {
  if (!isInside(root, candidate)) return false
  try {
    const physicalRoot = resolvedRoot ?? await realpath(root)
    const physicalCandidate = await realpath(candidate)
    const samePath = root === physicalRoot && candidate === physicalCandidate
    if (!samePath && !isInside(physicalRoot, physicalCandidate)) return false
    for (const [boundary, file] of [[root, candidate], [physicalRoot, physicalCandidate]] as const) {
      if (relative(boundary, file).split(sep).includes('node_modules')) return false
      const parent = dirname(file)
      let directory = parent
      while (directory !== boundary && !checkedDirectories?.has(`${boundary}\0${directory}`) && isInside(boundary, directory)) {
        if (await exists(join(directory, 'package.json'))) return false
        directory = dirname(directory)
      }
      checkedDirectories?.add(`${boundary}\0${parent}`)
      if (samePath) break
    }
    return true
  } catch {
    return false
  }
}

function deduplicatePlugins(plugins: ProjectApplicationContext['plugins']): ProjectApplicationContext['plugins'] {
  const seen = new Set<string>()
  return plugins.filter((plugin) => {
    const key = `${plugin.file}\0${plugin.localName}\0${plugin.package.specifier}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function stabilizeIssues(issues: ProjectContextIssue[]): ProjectContextIssue[] {
  const seen = new Set<string>()
  return issues
    .sort((left, right) => (
      compareText(left.file ?? '', right.file ?? '')
      || compareText(left.code, right.code)
      || compareText(left.message, right.message)
    ))
    .filter((issue) => {
      const key = `${issue.code}\0${issue.file ?? ''}\0${issue.message}\0${issue.targetFiles?.join('\0') ?? ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
