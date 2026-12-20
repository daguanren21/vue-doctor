import { extname, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import {
  createVueDoctorCacheKey,
  isDiagnosticPrimaryLocation,
  isDoctorDiagnosticDomain,
  isVueDoctorCacheDisabled,
  readVueDoctorCache,
  removeVueDoctorCache,
  writeVueDoctorCache,
  type Diagnostic,
  type DoctorRunOptions
} from '@daguanren21/vue-doctor-core'
import { diagnoseVueSource } from '@daguanren21/vue-doctor-rule-pack-vue'
import {
  analyzeParsedModule,
  analyzeSourceText,
  analyzeVueProfiles,
  discoverTargetFiles,
  parseVueSource,
  type VueScriptHandoff,
  type AnalyzeSourceTextOptions,
  type SourceAnalysisFact,
  type SourceDocument,
  type TargetFiles,
  type VueComponentUsage,
  type VueGlobalPluginUsage,
  type VueSourceFileResult,
  type VueSourceUsageReport
} from '@daguanren21/vue-doctor-source'
import pMap from 'p-map'
import {
  DoctorSourceWorkspace,
  defaultParallelMinBytes,
  parallelLimits,
  resolveMaxThreads,
  type generationSnapshot,
  type TargetRead,
  type TargetReads
} from './source-workspace.js'

const sourceCacheNamespace = 'source-v38'
// Small batches let the host drain work while the worker loads its parser.
const workerBatchBytes = 128 * 1024
// Cover parser startup on medium scans without retaining a large project's ASTs in the host.
const hostBatchBudget = 2 * 1024 * 1024
const workerBatchFiles = 64
const cacheWriteConcurrency = 32
// Keep graph reads responsive without waking the writer for every result.
const graphWriteConcurrency = 8
// Limit simultaneously retained JSON strings to ~2 MiB of UTF-16 plus
// the entry crossing the threshold. A single oversized result still advances.
const cacheWriteCodeUnits = 1024 * 1024
const diagnosticSourceExtensions = new Set(['.vue', '.js', '.mjs', '.cjs', '.ts', '.tsx'])

export interface DoctorSourceTask {
  file: string
  source: string
  vueVersion?: string
  analysisProfiles?: readonly AnalyzeSourceTextOptions[]
}

export type PreparedSourceDocument = Omit<SourceDocument, 'text'>

interface PendingAnalysis {
  write?: CacheWrite
  index: number
  key: string
  bytes: number
  task: DoctorSourceTask
}

export interface DoctorSourceFileAnalysis {
  fileResult: VueSourceFileResult
  components: VueComponentUsage[]
  globalPlugins: VueGlobalPluginUsage[]
  diagnostics: Diagnostic[]
  preparedDocument?: PreparedSourceDocument
  sourceFacts: SourceAnalysisFact[]
}

export interface DoctorSourceScan {
  source: VueSourceUsageReport
  diagnostics: Diagnostic[]
  cacheHits: number
  cacheMisses: number
  parallel: boolean
  /** All authoritative target texts, including external rule-pack languages. */
  sourceTexts: ReadonlyMap<string, string>
  invalidEncodingFiles: ReadonlySet<string>
  readFailures: ReadonlyMap<string, unknown>
  /** Compact document facts created by the source parser and safe to reuse. */
  preparedDocuments: ReadonlyMap<string, PreparedSourceDocument>
  sourceFacts: readonly SourceAnalysisFact[]
}

export function sourceKeyFor(file: string, version: string | undefined, hash: string, profileKey: string) {
  return createVueDoctorCacheKey([sourceCacheNamespace, file, version ?? '', hash, profileKey])
}

export async function scanDoctorSource(options: {
  root?: string
  scope?: DoctorRunOptions['scope']
  files?: DoctorRunOptions['files']
  /** Authoritative target selection; when present no discovery is repeated. */
  targetFiles?: TargetFiles
  vueVersion?: string
  /** Actual consuming-package versions keyed by target file, including unresolved entries. */
  vueVersions?: Readonly<Record<string, string | undefined>>
  cacheDirectory?: string
  parallel?: boolean
  analysisProfiles?: readonly AnalyzeSourceTextOptions[]
  workspace?: DoctorSourceWorkspace
  scriptHandoff?: VueScriptHandoff
} = {}, access?: typeof generationSnapshot, targetReads?: TargetReads): Promise<DoctorSourceScan> {
  const root = resolve(options.root ?? options.targetFiles?.root ?? process.cwd())
  const targetFiles = options.targetFiles ?? await discoverTargetFiles({
    root,
    scope: options.scope,
    files: options.files
  })
  const files = targetFiles.files.filter((file) => diagnosticSourceExtensions.has(extname(file)))
  const workspace = options.workspace ?? new DoctorSourceWorkspace()
  const ownsWorkspace = options.workspace === undefined
  const factCache = workspace.retainFacts ? options.workspace : undefined
  const useDiskCache = Boolean(options.cacheDirectory) || !isVueDoctorCacheDisabled()
  const startedAt = performance.now()
  let cacheHits = 0
  let cacheMisses = 0
  let usedParallel = false
  const writer = useDiskCache ? createSourceCacheWriter(options.cacheDirectory) : undefined

  try {
    const texts = new Map<string, string>()
    const invalidEncodingFiles = new Set<string>()
    const facts = new Map<string, TargetRead>()
    const readFailures = new Map<string, unknown>()
    await pMap(targetFiles.files, async (file) => {
      try {
        const fact = await (targetReads?.get(file) ?? workspace.read(file))
        facts.set(file, fact)
        texts.set(file, fact.source)
        if (fact.invalidEncoding) invalidEncodingFiles.add(file)
      } catch (error) {
        readFailures.set(file, error)
      }
    }, { concurrency: 64 })

    targetReads?.clear()
    const analyses = new Array<DoctorSourceFileAnalysis>(files.length)
    const profiles = normalizeProfiles(options.analysisProfiles ?? [])
    const profileKey = JSON.stringify(profiles)
    let pendingSourceBytes = 0
    const pending: PendingAnalysis[] = []
    let reusedModules = 0
    // Only misses need asynchronous work. Stream them so disk restores still
    // interleave with LRU lookups without scheduling a promise per warm file.
    function* misses() {
      for (let index = 0; index < files.length; index++) {
        const file = files[index]!
        const failure = readFailures.get(file)
        const fact = facts.get(file)
        if (failure || !fact) {
          analyses[index] = failedFileAnalysis(file, failure ?? 'Source file could not be read.')
          continue
        }
        const vueVersion = versionForFile(options, file)
        const key = sourceKeyFor(file, vueVersion, fact.contentHash, profileKey)
        // Encoding failures are annotated below, so even the runner needs its own
        // copy for those files. A valid literal U+FFFD can have the same text hash.
        const snapshot = fact.invalidEncoding ? undefined : access
        const inMemory = factCache?.getFact(key, snapshot)
        if (inMemory) {
          cacheHits++
          analyses[index] = inMemory
        } else {
          yield { file, index, fact, vueVersion, key, snapshot } as const
        }
      }
    }
    await pMap(misses(), async ({ file, index, fact, vueVersion, key, snapshot }) => {
      const prepared = fact.prepared?.key === key ? fact.prepared : undefined
      const onDisk = prepared
        ? prepared.bytes === undefined ? undefined : { value: prepared.value, bytes: prepared.bytes }
        : useDiskCache ? await readSourceCache(key, file, options.cacheDirectory) : undefined
      if (onDisk) {
        cacheHits += 1
        factCache?.restoreFact(key, file, onDisk.value, onDisk.bytes, snapshot)
        analyses[index] = onDisk.value
        return
      }
      cacheMisses += 1
      if (prepared) {
        usedParallel = true
        analyses[index] = prepared.value
        reusedModules++
      } else if (fact.scriptContext) {
        analyses[index] = { ...analyzeParsedModule(fact.scriptContext, fact.source), diagnostics: [], sourceFacts: [] }
        reusedModules++
      } else {
        pendingSourceBytes += fact.bytes
      }
      pending.push({
        index,
        key,
        write: prepared?.write ?? (analyses[index] ? writer?.enqueue(key, analyses[index]!) : undefined),
        bytes: fact.bytes,
        task: {
          file,
          source: fact.source,
          ...(vueVersion ? { vueVersion } : {}),
          ...(profiles.length ? { analysisProfiles: profiles } : {})
        }
      })
    }, { concurrency: 64 })

    facts.clear()
    const limits = parallelLimits()
    const parallel = options.parallel ?? (files.length >= limits.files && pendingSourceBytes >= limits.bytes)

    // Disk writes follow completion order. LRU admission and reports retain
    // their original order regardless of worker scheduling.
    const toParse = reusedModules ? pending.filter(item => !analyses[item.index]) : pending
    function complete(item: PendingAnalysis, result: DoctorSourceFileAnalysis) {
      analyses[item.index] = result
      item.write = writer?.enqueue(item.key, result)
    }
    if (parallel && toParse.length > 0) {
      // A giant SFC is indivisible. Start it early in its own isolate, never on
      // the editor thread, and leave capacity to drain ordinary files.
      const large = toParse.filter(item => item.bytes > workerBatchBytes)
      const regular = large.length ? toParse.filter(item => item.bytes <= workerBatchBytes) : toParse
      const largeBytes = large.reduce((sum, item) => sum + item.bytes, 0)
      const regularBytes = pendingSourceBytes - largeBytes
      const lanes = Math.min(toParse.length, Math.ceil(pendingSourceBytes / defaultParallelMinBytes))
      const shareHost = lanes > 1 && options.parallel === undefined && regularBytes >= workerBatchBytes
      // A template-heavy queue can contain many independent, expensive parses
      // even when its total text would normally justify only one or two lanes.
      const largeDemand = Math.max(1, Math.ceil(large.length / 3))
      const workers = Math.min(resolveMaxThreads(), Math.max(largeDemand, lanes - Number(shareHost)))
      const largeLanes = regularBytes < workerBatchBytes ? workers : Math.max(1, Math.floor(workers / 2))
      // Keep already-parsed scripts on the host, up to its existing budget.
      // Partition in place; results are always written by original file index.
      let reserved = 0
      let remaining = hostBatchBudget
      if (shareHost && options.scriptHandoff) {
        for (let i = 0; i < regular.length; i++) {
          const item = regular[i]!
          if (item.bytes > remaining || !options.scriptHandoff.has(item.task.file)) continue
          regular[i] = regular[reserved]!
          regular[reserved++] = item
          remaining -= item.bytes
        }
      }
      let next = reserved
      let nextLarge = 0
      const workerLane = async (lane: number) => {
        while (next < regular.length || (lane < largeLanes && nextLarge < large.length)) {
          const giant = lane < largeLanes ? large[nextLarge] : undefined
          const start = next
          const tasks: DoctorSourceTask[] = []
          if (giant) {
            nextLarge++
            tasks.push(giant.task)
          } else {
            let bytes = 0
            while (next < regular.length && tasks.length < workerBatchFiles) {
              const item = regular[next]!
              if (bytes + item.bytes > workerBatchBytes) break
              tasks.push(item.task)
              bytes += item.bytes
              next++
            }
          }
          // ASTs cannot cross the worker boundary. A failed batch reparses its own text.
          for (const task of tasks) options.scriptHandoff?.discard(task.file)
          const worker = await workspace.runWorkerTasks(tasks, () => tasks.map(task => analyzeDoctorSourceTask(task)))
          usedParallel ||= worker.parallel
          for (let i = 0; i < tasks.length; i++) {
            complete(giant ?? regular[start + i]!, worker.results[i]!)
          }
        }
      }
      const hostLane = async () => {
        let local = 0
        let deadline = performance.now() + 4
        while (local < reserved || (next < regular.length && regular[next]!.bytes <= remaining)) {
          const prepaid = local < reserved
          const item = prepaid ? regular[local++]! : regular[next++]!
          if (!prepaid) remaining -= item.bytes
          complete(item, analyzeDoctorSourceTask(item.task, options.scriptHandoff))
          if (performance.now() >= deadline) {
            await setImmediate()
            deadline = performance.now() + 4
          }
        }
      }
      const work = Array.from({ length: workers }, (_, lane) => workerLane(lane))
      if (shareHost) work.push(hostLane())
      const results = await Promise.allSettled(work)
      options.scriptHandoff?.clear()
      const failed = results.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    } else {
      let deadline = performance.now() + 4
      for (const item of toParse) {
        complete(item, analyzeDoctorSourceTask(item.task, options.scriptHandoff))
        // A mostly fused scan can still have a serial host tail. Let pending
        // disk completions advance without spinning up another parser lane.
        if (writer?.active && performance.now() >= deadline) {
          await setImmediate()
          deadline = performance.now() + 4
        }
      }
      options.scriptHandoff?.clear()
    }
    workspace.recordParses(pending.length)

    // Cache the unannotated facts before applying generation-specific encoding failures.
    await writer?.finish()
    if (factCache) {
      for (const item of pending) {
        const file = item.task.file
        const snapshot = invalidEncodingFiles.has(file) ? undefined : access
        const result = analyses[item.index]!
        if (item.write) factCache.restoreFact(item.key, file, result, item.write.bytes, snapshot)
        else factCache.setFact(item.key, file, result, snapshot)
      }
    }

    for (const analysis of analyses) {
      if (!invalidEncodingFiles.has(analysis.fileResult.file)) continue
      const message = 'Source file contains invalid UTF-8 encoding; analysis evidence is incomplete.'
      const markFailed = (result: DoctorSourceFileAnalysis['fileResult']) => {
        result.blocks = result.blocks.length
          ? result.blocks.map(block => ({ ...block, status: 'failed', message }))
          : failedFileAnalysis(result.file, message).fileResult.blocks
      }
      markFailed(analysis.fileResult)
      for (const fact of analysis.sourceFacts) markFailed(fact.analysis.fileResult)
    }
    const components: VueComponentUsage[] = []
    const globalPlugins: VueGlobalPluginUsage[] = []
    const fileResults: VueSourceFileResult[] = []
    const diagnostics: Diagnostic[] = []
    const sourceFacts: SourceAnalysisFact[] = []
    const preparedDocuments = new Map<string, PreparedSourceDocument>()
    for (const analysis of analyses) {
      fileResults.push(analysis.fileResult)
      for (const component of analysis.components) components.push(component)
      for (const plugin of analysis.globalPlugins) globalPlugins.push(plugin)
      for (const diagnostic of analysis.diagnostics) diagnostics.push(diagnostic)
      for (const fact of analysis.sourceFacts) sourceFacts.push(fact)
      if (analysis.preparedDocument) {
        preparedDocuments.set(analysis.fileResult.file, analysis.preparedDocument)
      }
    }
    return {
      source: {
        root,
        files,
        discoveryIssues: structuredClone(targetFiles.issues),
        components,
        globalPlugins,
        fileResults
      },
      diagnostics,
      cacheHits,
      cacheMisses,
      parallel: usedParallel,
      sourceTexts: texts,
      invalidEncodingFiles,
      readFailures,
      preparedDocuments,
      sourceFacts
    }
  } finally {
    try {
      if (writer?.active) await writer.finish()
    } finally {
      workspace.recordAnalysisTime(performance.now() - startedAt)
      if (ownsWorkspace) await workspace.close()
    }
  }
}

export function analyzeDoctorSourceTask(task: DoctorSourceTask, handoff?: VueScriptHandoff): DoctorSourceFileAnalysis {
  try {
    const { analyzed, sourceFacts, scriptBindings } = task.file.endsWith('.vue')
      ? analyzeVueProfiles(
          task.file, task.source, normalizeProfiles(task.analysisProfiles ?? []),
          parseVueSource(task.source, task.file, handoff, 'syntax-only')
        )
      : { analyzed: analyzeSourceText(task.file, task.source), sourceFacts: [], scriptBindings: undefined }
    const diagnostics = analyzed.parsed
      ? diagnoseVueSource({
          file: task.file,
          parsed: analyzed.parsed,
          scriptBindingFacts: scriptBindings,
          source: task.source,
          vueVersion: task.vueVersion,
          assumeLatestVueVersion: false
        })
      : []
    return {
      fileResult: analyzed.fileResult,
      components: analyzed.components,
      globalPlugins: analyzed.globalPlugins,
      diagnostics,
      preparedDocument: analyzed.preparedDocument,
      sourceFacts
    }
  } catch (error) {
    return failedFileAnalysis(task.file, error)
  }
}

interface CacheWrite {
  bytes: number
}

export function createSourceCacheWriter(directory?: string, mode: 'scan' | 'graph' = 'scan') {
  const queue: { key: string; result: DoctorSourceFileAnalysis; write: CacheWrite }[] = []
  let writing: Promise<void> | undefined
  let failure: { error: unknown } | undefined
  let next = 0
  let closed = false
  const ready = () => queue.length - next >= (closed || mode === 'scan' ? 1 : cacheWriteConcurrency)
  const fail = (error: unknown) => { failure ??= { error } }

  async function drain() {
    // Give the lane that just completed a chance to submit its next batch.
    await setImmediate()
    // The batching threshold only controls wakeups. Drain the whole backlog
    // in smaller waves so a partial batch cannot pin the consumed queue.
    while (!failure && next < queue.length) {
      const limit = mode === 'graph' && !closed ? graphWriteConcurrency : cacheWriteConcurrency
      const writes: Promise<void>[] = []
      let units = 0
      try {
        while (next < queue.length && writes.length < limit && units < cacheWriteCodeUnits) {
          const item = queue[next++]!
          const value = JSON.stringify(item.result)
          item.write.bytes = Buffer.byteLength(value)
          units += value.length
          writes.push(writeVueDoctorCache(sourceCacheNamespace, item.key, value, directory).catch(fail))
        }
        if (next === queue.length) {
          queue.length = 0
          next = 0
        }
      } catch (error) {
        fail(error)
      }
      await Promise.all(writes)
    }
    writing = undefined
  }

  return {
    get active() { return !!writing },
    enqueue(key: string, result: DoctorSourceFileAnalysis) {
      // A failed discovery may still have outstanding frontier reads.
      if (closed || failure) return
      const write: CacheWrite = { bytes: 0 }
      queue.push({ key, result, write })
      // Fused workers trickle in one file at a time. Submit full batches
      // during graph discovery rather than waking the writer for each file.
      if (!writing && ready()) writing = drain()
      return write
    },
    async finish() {
      closed = true
      if (!writing && !failure && ready()) writing = drain()
      await writing
      if (failure) throw failure.error
    }
  }
}

export async function readSourceCache(
  key: string,
  file: string,
  cacheDirectory: string | undefined
): Promise<{ value: DoctorSourceFileAnalysis; bytes: number } | undefined> {
  const cached = await readVueDoctorCache(sourceCacheNamespace, key, cacheDirectory)
  if (!cached) return undefined
  let value: unknown
  try {
    value = JSON.parse(cached.toString('utf8'))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  if (isSourceFileAnalysis(value, file)) return { value, bytes: cached.byteLength }
  await removeVueDoctorCache(sourceCacheNamespace, key, cacheDirectory)
  return undefined
}

function isSourceFileAnalysis(value: unknown, file: string): value is DoctorSourceFileAnalysis {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const analysis = value as DoctorSourceFileAnalysis
  return isSourceUsageAnalysis(analysis, file)
    && Array.isArray(analysis.diagnostics) && analysis.diagnostics.every(isCachedDiagnostic)
    && optional(analysis.preparedDocument, document => isPreparedDocument(document, file))
    && Array.isArray(analysis.sourceFacts) && analysis.sourceFacts.every(fact => isSourceFact(fact, file))
}

function isSourceFact(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const fact = value as SourceAnalysisFact
  return fact.file === file && typeof fact.options === 'object' && fact.options !== null && !Array.isArray(fact.options)
    && optional(fact.options.includeNativeElements, isBoolean) && optional(fact.options.resolveConstants, isBoolean)
    && isSourceUsageAnalysis(fact.analysis, file)
}

function isSourceUsageAnalysis(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const analysis = value as SourceAnalysisFact['analysis']
  return isSourceFileResult(analysis.fileResult, file)
    && Array.isArray(analysis.components) && analysis.components.every(component => isComponentUsage(component, file))
    && Array.isArray(analysis.globalPlugins) && analysis.globalPlugins.every(plugin => isGlobalPlugin(plugin, file))
}

function isSourceFileResult(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const result = value as VueSourceFileResult
  return result.file === file && Array.isArray(result.blocks) && result.blocks.every(block => (
    typeof block === 'object' && block !== null && !Array.isArray(block)
    && isSourceBlockKind(block.kind)
    && (block.status === 'available' || block.status === 'absent' || block.status === 'failed')
    && optional(block.lang, isString) && optional(block.message, isString)
  ))
}

function isComponentUsage(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const usage = value as VueComponentUsage
  return usage.file === file && isString(usage.tag) && isString(usage.componentName)
    && optional(usage.applicationId, isString) && isLocation(usage.loc) && optional(usage.parent, isLocation)
    && optional(usage.childContent, content => content === 'text' || content === 'graphic-only' || content === 'empty' || content === 'unknown')
    && Array.isArray(usage.props) && usage.props.every(isPropUsage)
    && Array.isArray(usage.propSpreads) && usage.propSpreads.every(spread => (
      typeof spread === 'object' && spread !== null && !Array.isArray(spread)
      && optional(spread.expression, isString) && isLocation(spread.loc)
    ))
    && Array.isArray(usage.events) && usage.events.every(event => isNamedUsage(event)
      && isStringArray(event.modifiers) && optional(event.handler, isEventHandler))
    && Array.isArray(usage.models) && usage.models.every(model => (
      typeof model === 'object' && model !== null && !Array.isArray(model)
      && optional(model.argument, isString) && optional(model.expression, isString)
      && isStringArray(model.modifiers) && isLocation(model.loc)
    ))
    && Array.isArray(usage.slots) && usage.slots.every(isNamedUsage)
    && Array.isArray(usage.directives) && usage.directives.every(directive => isNamedUsage(directive)
      && optional(directive.argument, isString) && isStringArray(directive.modifiers)
      && optional(directive.staticEvidence, isStaticKnowledge))
    && optional(usage.origin, isComponentOrigin)
}

function isPropUsage(value: unknown): boolean {
  if (!isNamedUsage(value)) return false
  const prop = value as VueComponentUsage['props'][number]
  return (prop.kind === 'static' || prop.kind === 'dynamic' || prop.kind === 'boolean')
    && optional(prop.value, isString) && optional(prop.staticValue, isStaticValue)
    && optional(prop.staticEvidence, isStaticKnowledge)
}

function isNamedUsage(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const usage = value as VueComponentUsage['slots'][number]
  return isString(usage.name) && optional(usage.expression, isString) && isLocation(usage.loc)
}

function isEventHandler(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const handler = value as NonNullable<VueComponentUsage['events'][number]['handler']>
  return (handler.kind === 'inline' || handler.kind === 'reference')
    && isStringArray(handler.parameters) && optional(handler.minArity, isCount)
    && optional(handler.maxArity, arity => arity === null || isCount(arity))
    && optional(handler.payloadUsage, usage => usage === 'ignored' || usage === 'unknown')
}

function isComponentOrigin(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const origin = value as NonNullable<VueComponentUsage['origin']>
  return (origin.kind === 'direct-import' || origin.kind === 'local-import' || origin.kind === 'global-plugin' || origin.kind === 'unique-contract-match')
    && optional(origin.package, isPackageReference) && optional(origin.importedName, isString)
    && optional(origin.importSource, isString)
    && (origin.templateBinding === undefined || origin.templateBinding === 'script-setup' || origin.templateBinding === 'components-option')
}

function isGlobalPlugin(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const plugin = value as VueGlobalPluginUsage
  return plugin.file === file && isPackageReference(plugin.package) && isString(plugin.localName)
    && optional(plugin.applicationId, isString)
}

function isPackageReference(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const reference = value as VueGlobalPluginUsage['package']
  return isString(reference.specifier) && isString(reference.packageName) && optional(reference.subpath, isString)
}

function isStaticValue(value: unknown, depth = 0): boolean {
  if (depth > 128) return false
  if (value === null || isString(value) || isBoolean(value)) return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(item => isStaticValue(item, depth + 1))
  return typeof value === 'object' && Object.values(value).every(item => isStaticValue(item, depth + 1))
}

function isStaticKnowledge(value: unknown, depth = 0): boolean {
  if (depth > 128 || typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const knowledge = value as NonNullable<VueComponentUsage['props'][number]['staticEvidence']>
  return isBoolean(knowledge.complete)
    && optional(knowledge.value, item => isStaticValue(item, depth + 1))
    && optional(knowledge.properties, properties => typeof properties === 'object'
      && properties !== null && !Array.isArray(properties)
      && Object.values(properties).every(item => isStaticKnowledge(item, depth + 1)))
    && optional(knowledge.elements, elements => Array.isArray(elements)
      && elements.every(item => isStaticKnowledge(item, depth + 1)))
}

function isPreparedDocument(value: unknown, file: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const document = value as PreparedSourceDocument
  return document.file === file && isString(document.language)
    && optional(document.textUnavailable, reason => reason === 'read-failed' || reason === 'invalid-encoding')
    && Array.isArray(document.blocks) && document.blocks.every(block => (
      typeof block === 'object' && block !== null && !Array.isArray(block)
      && (block.kind === 'template' || block.kind === 'script' || block.kind === 'style' || block.kind === 'document')
      && isString(block.lang) && isString(block.content) && isLocation(block.loc)
      && isCount(block.start) && isCount(block.end) && block.end >= block.start
      && typeof block.attributes === 'object' && block.attributes !== null && !Array.isArray(block.attributes)
      && Object.values(block.attributes).every(attribute => isString(attribute) || isBoolean(attribute))
    ))
    && Array.isArray(document.errors) && document.errors.every(isSourceError)
    && optional(document.structuralFailures, failures => Array.isArray(failures)
      && failures.every(failure => isSourceError(failure) && optional(failure.block, isSourceBlockKind)))
}

function isSourceError(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const error = value as SourceDocument['errors'][number]
  return isString(error.message) && optional(error.line, isCount) && optional(error.column, isCount)
}

function isCachedDiagnostic(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const diagnostic = value as Diagnostic
  return isString(diagnostic.code) && isString(diagnostic.message)
    && (diagnostic.severity === 'info' || diagnostic.severity === 'warning' || diagnostic.severity === 'error')
    && (diagnostic.confidence === 'low' || diagnostic.confidence === 'medium' || diagnostic.confidence === 'high')
    && optional(diagnostic.id, isString) && optional(diagnostic.file, isString) && optional(diagnostic.rulePack, isString)
    && optional(diagnostic.domain, isDoctorDiagnosticDomain) && optional(diagnostic.tags, isStringArray)
    && Array.isArray(diagnostic.evidence) && diagnostic.evidence.every(isDiagnosticEvidence)
    && Array.isArray(diagnostic.fixes) && diagnostic.fixes.every(fix => (
      typeof fix === 'object' && fix !== null && !Array.isArray(fix)
      && isString(fix.title) && optional(fix.description, isString) && optional(fix.kind, kind => kind === 'suggestion')
    ))
    && optional(diagnostic.primaryLocation, isDiagnosticPrimaryLocation)
    && optional(diagnostic.edits, edits => Array.isArray(edits) && edits.every(edit => (
      typeof edit === 'object' && edit !== null && !Array.isArray(edit)
      && isString(edit.file) && isString(edit.newText) && isLocation(edit.start) && isLocation(edit.end)
      && (edit.end.line > edit.start.line || (edit.end.line === edit.start.line && edit.end.column >= edit.start.column))
    )))
}

function isDiagnosticEvidence(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const evidence = value as Diagnostic['evidence'][number]
  return isString(evidence.kind) && optional(evidence.file, isString) && optional(evidence.message, isString)
    && optional(evidence.line, isCount) && optional(evidence.column, isCount)
    && optional(evidence.endLine, isCount) && optional(evidence.endColumn, isCount)
    && optional(evidence.git, git => {
      if (typeof git !== 'object' || git === null || Array.isArray(git)) return false
      const attribution = git as NonNullable<Diagnostic['evidence'][number]['git']>
      return isString(attribution.commit) && isString(attribution.authorName)
        && optional(attribution.authoredAt, isString) && optional(attribution.summary, isString)
        && optional(attribution.uncommitted, isBoolean)
    })
}

function isSourceBlockKind(value: unknown): boolean {
  return value === 'template' || value === 'script' || value === 'script-setup'
}

function isLocation(value: unknown): value is { line: number; column: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return 'line' in value && isCount(value.line) && value.line >= 1
    && 'column' in value && isCount(value.column) && value.column >= 1
}

function optional(value: unknown, predicate: (value: unknown) => boolean): boolean {
  return value === undefined || predicate(value)
}

function isString(value: unknown): value is string { return typeof value === 'string' }
function isBoolean(value: unknown): value is boolean { return typeof value === 'boolean' }
function isCount(value: unknown): value is number { return Number.isInteger(value) && Number(value) >= 0 }
function isStringArray(value: unknown): boolean { return Array.isArray(value) && value.every(isString) }

function failedFileAnalysis(file: string, error: unknown): DoctorSourceFileAnalysis {
  return {
    fileResult: {
      file,
      blocks: [{
        kind: file.endsWith('.vue') ? 'template' : 'script',
        status: 'failed',
        message: error instanceof Error ? error.message : String(error)
      }]
    },
    components: [],
    globalPlugins: [],
    diagnostics: [],
    sourceFacts: []
  }
}

function normalizeProfiles(
  profiles: readonly AnalyzeSourceTextOptions[]
): AnalyzeSourceTextOptions[] {
  const unique = new Map<string, AnalyzeSourceTextOptions>()
  for (const profile of profiles) {
    const normalized = {
      ...(profile.includeNativeElements ? { includeNativeElements: true } : {}),
      ...(profile.resolveConstants ? { resolveConstants: true } : {})
    }
    unique.set(JSON.stringify(normalized), normalized)
  }
  return [...unique.values()].sort((left, right) => (
    JSON.stringify(left) < JSON.stringify(right) ? -1 : 1
  ))
}

function versionForFile(
  options: {
    vueVersion?: string
    vueVersions?: Readonly<Record<string, string | undefined>>
  },
  file: string
): string | undefined {
  return options.vueVersions && Object.prototype.hasOwnProperty.call(options.vueVersions, file)
    ? options.vueVersions[file]
    : options.vueVersion
}

