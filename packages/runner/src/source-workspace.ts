import { hash as digest } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Piscina as PiscinaInstance } from 'piscina'
import { analyzeProjectModuleContext, type SourceModuleContext, type VueScriptHandoff } from '@daguanren21/vue-doctor-source'
import type {
  DoctorSourceFileAnalysis,
  DoctorSourceTask
} from './source-analysis.js'

const defaultMaxBytes = 64 * 1024 * 1024
// Let bytes limit ordinary projects; cap the overhead of many tiny facts separately.
const defaultMaxEntries = defaultMaxBytes / 2_048
const defaultMaxThreads = 4
export const defaultParallelMinBytes = 1_000_000

export function parallelLimits() {
  return {
    files: positiveInteger(Number(process.env.VUE_DOCTOR_PARALLEL_THRESHOLD), 512),
    bytes: positiveInteger(Number(process.env.VUE_DOCTOR_PARALLEL_MIN_BYTES), defaultParallelMinBytes)
  }
}

export interface EntryTask {
  file: string
  source: string
  vueImportRoots: readonly string[]
  vue?: { vueVersion?: string }
}

export interface EntryWorkload {
  access?: typeof generationSnapshot
  pendingBytes: number
  minBytes: number
  vue?: {
    vueVersion?: string
    sourceKeyFor: typeof import('./source-analysis.js').sourceKeyFor
    readSourceCache: typeof import('./source-analysis.js').readSourceCache
    writer?: ReturnType<typeof import('./source-analysis.js').createSourceCacheWriter>
  }
}

/** Internal capability for the runner's read-only analysis path. Not a package export. */
export const generationSnapshot = Symbol('generationSnapshot')

/** Logical target paths only. Owned by one run, never by the session. */
export type TargetRead = SourceTextFact & {
  scriptContext?: SourceModuleContext
  prepared?: { key: string; value: DoctorSourceFileAnalysis; bytes?: number; write?: { bytes: number } }
}
export type TargetReads = Map<string, Promise<TargetRead>>

export interface DoctorSourceWorkspaceOptions {
  /** One-shot scans still share a worker pool and disk cache, but have no next generation. */
  retainFacts?: boolean
  maxEntries?: number
  maxBytes?: number
  readSource?: (file: string) => Promise<string | Uint8Array>
  createPool?: () => Promise<SourceWorkerPool>
}

export interface SourceWorkerPool {
  run(tasks: DoctorSourceTask[]): Promise<DoctorSourceFileAnalysis[]>
  runEntry?(task: EntryTask): Promise<SourceModuleContext & { analysis?: DoctorSourceFileAnalysis }>
  destroy(): Promise<void>
}

export interface DoctorSourceWorkspaceStats {
  sourceReads: number
  sourceBytes: number
  factCacheHits: number
  factCacheMisses: number
  parseCount: number
  analysisMilliseconds: number
  workerPoolStarts: number
  workerFallbacks: number
  factCacheEntries: number
  factCacheBytes: number
}

export interface SourceTextFact {
  file: string
  source: string
  contentHash: string
  bytes: number
  invalidEncoding: boolean
}

interface FactCacheEntry<T> {
  key: string
  file: string
  bytes: number
  value: T
  pass: number
}

type FactCache<T> = Map<string, FactCacheEntry<T>>

/**
 * Per-host source state. Files are always re-read; only immutable, content-keyed
 * analysis facts survive between generations.
 */
export class DoctorSourceWorkspace {
  readonly retainFacts: boolean
  readonly #maxEntries: number
  readonly #maxBytes: number
  readonly #readSource: (file: string) => Promise<string | Uint8Array>
  readonly #createPool: () => Promise<SourceWorkerPool>
  readonly #entries: FactCache<SourceModuleContext> = new Map()
  readonly #facts: FactCache<DoctorSourceFileAnalysis> = new Map()
  readonly #stats: Omit<DoctorSourceWorkspaceStats, 'factCacheEntries' | 'factCacheBytes'> = {
    sourceReads: 0,
    sourceBytes: 0,
    factCacheHits: 0,
    factCacheMisses: 0,
    parseCount: 0,
    analysisMilliseconds: 0,
    workerPoolStarts: 0,
    workerFallbacks: 0
  }
  #factBytes = 0
  #entryBytes = 0
  #pass = 0
  #sourceAdmissionDelay: number | undefined
  #poolPromise: Promise<SourceWorkerPool> | undefined
  #activeDispatches = 0
  #retiring: Promise<void> | undefined
  #poolUnavailable = false
  #closed = false

  constructor(options: DoctorSourceWorkspaceOptions = {}) {
    this.retainFacts = options.retainFacts ?? true
    this.#maxEntries = positiveInteger(options.maxEntries, defaultMaxEntries)
    this.#maxBytes = positiveInteger(options.maxBytes, defaultMaxBytes)
    this.#readSource = options.readSource ?? ((file) => readFile(file))
    this.#createPool = options.createPool ?? createPiscinaPool
  }

  async read(file: string): Promise<SourceTextFact> {
    this.#assertOpen()
    const read = await this.#readSource(file)
    const decoded = typeof read === 'string' ? { source: read, invalidEncoding: false } : decodeSource(read)
    const source = decoded.source
    // Valid UTF-8 round-trips byte for byte (including the preserved BOM).
    // For malformed input the cache key must still describe the decoded text.
    const content = decoded.invalidEncoding ? source : read
    const bytes = typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength
    this.#stats.sourceReads += 1
    this.#stats.sourceBytes += bytes
    return {
      file,
      source,
      bytes,
      invalidEncoding: decoded.invalidEncoding,
      contentHash: digest('sha256', content)
    }
  }

  /** Reuse syntax facts only. Re-resolve every import and package boundary on each scan. */
  analyzeEntry(file: string, source: string, vueImportRoots: readonly string[], scriptHandoff?: VueScriptHandoff): SourceModuleContext
  analyzeEntry(file: string, input: string | SourceTextFact, vueImportRoots: readonly string[], scriptHandoff: VueScriptHandoff | undefined, workload: EntryWorkload | undefined): SourceModuleContext | Promise<SourceModuleContext>
  analyzeEntry(file: string, input: string | SourceTextFact, vueImportRoots: readonly string[], scriptHandoff?: VueScriptHandoff, workload?: EntryWorkload) {
    this.#assertOpen()
    const source = typeof input === 'string' ? input : input.source
    let key: string | undefined
    if (this.retainFacts) {
      const hash = typeof input === 'string' ? digest('sha256', source) : input.contentHash
      key = JSON.stringify([file, vueImportRoots, hash])
      const cached = this.#lookup(this.#entries, key, workload?.access)
      if (cached) {
        // Only plugin records can escape the graph into a caller-owned report.
        if (workload?.access === generationSnapshot && (cached.applications.length || cached.vueConstructorPlugins?.length)) {
          return structuredClone(cached)
        }
        return cached
      }
    }
    if (workload) {
      workload.pendingBytes += typeof input === 'string' ? Buffer.byteLength(source) : input.bytes
      if (workload.pendingBytes >= workload.minBytes) {
        const target = typeof input !== 'string' && file.endsWith('.vue') && workload.vue ? input : undefined
        return this.#analyzeEntryInPool(key, { file, source, vueImportRoots }, target, workload.vue)
      }
    }
    const context = analyzeProjectModuleContext(file, source, { vueImportRoots, scriptHandoff })
    if (key !== undefined) this.#store(this.#entries, key, file, context)
    return context
  }

  async #analyzeEntryInPool(key: string | undefined, task: EntryTask, target?: TargetRead, vue?: EntryWorkload['vue']): Promise<SourceModuleContext> {
    let sourceKey: string | undefined
    if (target && vue) {
      sourceKey = vue.sourceKeyFor(task.file, vue.vueVersion, target.contentHash, '[]')
      if (!this.#facts.has(sourceKey)) {
        const cached = await vue.readSourceCache(sourceKey, task.file, undefined)
        if (cached) target.prepared = { key: sourceKey, ...cached }
        else task.vue = { vueVersion: vue.vueVersion }
      }
    }
    const local = (): SourceModuleContext & { analysis?: DoctorSourceFileAnalysis } =>
      analyzeProjectModuleContext(task.file, task.source, { vueImportRoots: task.vueImportRoots })
    const { results } = await this.#dispatch(pool => pool.runEntry ? pool.runEntry(task) : local(), local)
    // Never put generation-specific Vue diagnostics in the graph cache.
    if (results.analysis && target && sourceKey) {
      target.prepared = {
        key: sourceKey, value: results.analysis,
        write: vue?.writer?.enqueue(sourceKey, results.analysis)
      }
      delete results.analysis
    }
    if (key !== undefined) this.#store(this.#entries, key, task.file, results)
    return results
  }

  getFact(key: string, access?: typeof generationSnapshot): DoctorSourceFileAnalysis | undefined {
    this.#assertOpen()
    const cached = this.#lookup(this.#facts, key, access)
    if (cached) {
      this.#stats.factCacheHits += 1
      this.#sourceAdmissionDelay = undefined
    } else {
      this.#stats.factCacheMisses += 1
      this.#sourceAdmissionDelay ??= 0
    }
    return cached
  }

  #lookup<T>(cache: FactCache<T>, key: string, access?: typeof generationSnapshot): T | undefined {
    const cached = cache.get(key)
    if (!cached) return undefined
    cache.delete(key)
    cached.pass = this.#pass
    cache.set(key, cached)
    return access === generationSnapshot ? cached.value : structuredClone(cached.value)
  }

  /** Return the serialized snapshot already computed for the LRU byte budget. */
  setFact(key: string, file: string, value: DoctorSourceFileAnalysis, access?: typeof generationSnapshot): string {
    this.#assertOpen()
    const serialized = JSON.stringify(value)
    if (this.retainFacts) this.#store(this.#facts, key, file, value, Buffer.byteLength(serialized), access)
    return serialized
  }

  restoreFact(key: string, file: string, value: DoctorSourceFileAnalysis, bytes: number, access?: typeof generationSnapshot): void {
    this.#assertOpen()
    if (this.retainFacts) this.#store(this.#facts, key, file, value, bytes, access)
  }

  #store<T>(cache: FactCache<T>, key: string, file: string, value: T,
    bytes = Buffer.byteLength(JSON.stringify(value)), access?: typeof generationSnapshot): void {
    const existing = cache.get(key)
    if (existing) this.#remove(cache, existing)

    // Graph syntax is small, expensive to reconstruct and has no disk fallback.
    // Source snapshots can use all remaining space, but never displace the graph.
    const isEntry = cache === this.#entries
    if (bytes > this.#maxBytes) return
    if (!isEntry && (this.#entries.size === this.#maxEntries || bytes + this.#entryBytes > this.#maxBytes)) {
      return
    }
    // During a run of misses, allow one replacement per resident set of disk
    // refills. Otherwise a sequential scan evicts every fact just before reuse.
    if (!isEntry && !existing && this.#sourceAdmissionDelay !== undefined && this.#overBudget(bytes)) {
      if (this.#sourceAdmissionDelay > 0) {
        this.#sourceAdmissionDelay -= 1
        return
      }
      this.#sourceAdmissionDelay = this.#facts.size - 1
    }
    while (this.#overBudget(bytes)) {
      const victims = this.#facts.size ? this.#facts : this.#entries
      this.#remove(victims, victims.values().next().value!)
    }
    // Only the runner consumes its own results read-only, just as on cache hits.
    cache.set(key, { key, file, bytes, pass: this.#pass, value: access === generationSnapshot ? value : structuredClone(value) })
    this.#factBytes += bytes
    if (isEntry) this.#entryBytes += bytes
  }

  #overBudget(incomingBytes: number): boolean {
    const entries = this.#facts.size + this.#entries.size + 1
    return entries > this.#maxEntries || this.#factBytes + incomingBytes > this.#maxBytes
  }

  #remove(cache: FactCache<unknown>, entry: FactCacheEntry<unknown>): void {
    cache.delete(entry.key)
    this.#factBytes -= entry.bytes
    if (cache === this.#entries) this.#entryBytes -= entry.bytes
  }

  /** A session has scanned its full target set. Hits and inserts move to the
   * LRU tail, so superseded revisions and deleted files form an unused prefix. */
  pruneUnusedFacts(): void {
    this.#assertOpen()
    for (const cache of [this.#entries, this.#facts]) {
      for (const entry of cache.values()) {
        if (entry.pass === this.#pass) break
        this.#remove(cache, entry)
      }
    }
    this.#pass++
  }

  recordParses(count: number): void {
    this.#stats.parseCount += count
  }

  recordAnalysisTime(milliseconds: number): void {
    this.#stats.analysisMilliseconds += milliseconds
  }

  async runWorkerTasks(
    tasks: DoctorSourceTask[],
    fallback: () => DoctorSourceFileAnalysis[]
  ): Promise<{ results: DoctorSourceFileAnalysis[]; parallel: boolean }> {
    return this.#dispatch(pool => pool.run(tasks), fallback)
  }

  async #dispatch<T>(run: (pool: SourceWorkerPool) => Promise<T> | T, fallback: () => T) {
    if (this.#retiring) await this.#retiring
    this.#assertOpen()
    if (this.#poolUnavailable) return { results: fallback(), parallel: false }
    this.#activeDispatches++
    try {
      const pool = await this.#getPool()
      return { results: await run(pool), parallel: true }
    } catch (error) {
      if (!this.#poolUnavailable) {
        this.#stats.workerFallbacks += 1
        this.#poolUnavailable = true
        const pool = await this.#poolPromise?.catch(() => undefined)
        this.#poolPromise = undefined
        await pool?.destroy().catch(() => undefined)
        // An oversized file can exceed the isolate budget without making the
        // worker installation unusable for the remaining files or later edits.
        if ((error as NodeJS.ErrnoException)?.code === 'ERR_WORKER_OUT_OF_MEMORY') this.#poolUnavailable = false
      }
      return { results: fallback(), parallel: false }
    } finally {
      this.#activeDispatches--
    }
  }

  /** Drop idle isolates without invalidating source facts or interrupting a concurrent generation. */
  releaseIdleWorkers(): Promise<void> | undefined {
    if (this.#closed || this.#activeDispatches || !this.#poolPromise) return this.#retiring
    // Detach synchronously. A later dispatch waits for exit before it starts a replacement.
    const pool = this.#poolPromise
    this.#poolPromise = undefined
    this.#retiring = pool.then(instance => instance.destroy()).finally(() => {
      this.#retiring = undefined
    })
    return this.#retiring
  }

  invalidate(pathOrPaths?: string | readonly string[]): void {
    this.#assertOpen()
    if (pathOrPaths === undefined) {
      this.#clear()
      return
    }
    this.#sourceAdmissionDelay = undefined
    const paths = (typeof pathOrPaths === 'string' ? [pathOrPaths] : pathOrPaths)
      .map((path) => resolve(path))
    for (const cache of [this.#entries, this.#facts]) {
      for (const entry of cache.values()) {
        if (paths.some(path => entry.file === path || isInside(path, entry.file))) this.#remove(cache, entry)
      }
    }
  }

  getStats(): DoctorSourceWorkspaceStats {
    return {
      ...this.#stats,
      factCacheEntries: this.#facts.size + this.#entries.size,
      factCacheBytes: this.#factBytes
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    try {
      if (this.#retiring) await this.#retiring
      const pool = await this.#poolPromise?.catch(() => undefined)
      this.#poolPromise = undefined
      await pool?.destroy().catch(() => undefined)
    } finally {
      this.#clear()
    }
  }

  #clear(): void {
    this.#entries.clear()
    this.#facts.clear()
    this.#factBytes = 0
    this.#entryBytes = 0
    this.#sourceAdmissionDelay = undefined
  }

  async #getPool(): Promise<SourceWorkerPool> {
    this.#poolPromise ??= this.#createPool().then((pool) => {
      this.#stats.workerPoolStarts += 1
      return pool
    })
    return this.#poolPromise
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('Vue Doctor source workspace is closed.')
  }
}

async function createPiscinaPool(): Promise<SourceWorkerPool> {
  const { Piscina } = await import('piscina')
  const maxThreads = resolveMaxThreads()
  const pool: PiscinaInstance = new Piscina({
    filename: new URL('./source-worker.mjs', import.meta.url).href,
    workerData: { vueDoctorSourceWorker: true },
    // Bound transient parser allocations as well as promoted objects. The
    // default young generation scales with the host and is paid per isolate.
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
    // Bridge import resolution and source discovery without repeatedly loading
    // the parser. Idle editor sessions still release every isolate.
    minThreads: 0,
    idleTimeout: 500,
    maxThreads
  })
  return {
    run: (tasks) => pool.run(tasks),
    runEntry: task => pool.run(task),
    destroy: () => pool.destroy()
  }
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && (value ?? 0) > 0 ? value! : fallback
}

export function resolveMaxThreads(): number {
  const configured = Number(process.env.VUE_DOCTOR_MAX_THREADS)
  const requested = Number.isInteger(configured) && configured >= 1
    ? configured
    : defaultMaxThreads
  return Math.max(1, Math.min(requested, availableParallelism() - 1 || 1))
}

function isInside(root: string, path: string): boolean {
  const fromRoot = relative(root, path)
  return fromRoot !== '..'
    && !fromRoot.startsWith(`..${sep}`)
    && !isAbsolute(fromRoot)
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function decodeSource(bytes: Uint8Array): { source: string; invalidEncoding: boolean } {
  try {
    return {
      source: utf8.decode(bytes),
      invalidEncoding: false
    }
  } catch {
    return { source: Buffer.from(bytes).toString('utf8'), invalidEncoding: true }
  }
}
