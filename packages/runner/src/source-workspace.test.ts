import { EventEmitter, once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { analyzeProjectModuleContext, VueScriptHandoff } from '@daguanren21/vue-doctor-source'
import { scanDoctorSource, analyzeDoctorSourceTask, createSourceCacheWriter, readSourceCache, sourceKeyFor, type DoctorSourceTask } from './source-analysis.js'
import { DoctorSourceWorkspace } from './source-workspace.js'
import analyzeSourceInWorker from './source-worker.js'

describe('Doctor source workspace', () => {
  test('fused worker preserves graph, Unicode locations, aliased watchers and parser failures', () => {
    const file = '/fixture/Panel.vue'
    const vueVersion = '3.5.0'
    for (const script of [
      `import { watch as observe, ref } from 'vue'; const n = ref(0); observe(n, () => n.value++)`,
      `const broken: number = ;`
    ]) {
      const source = `<template>中文😀</template>\r\n<script setup lang="ts">import Child from './Child.vue'; ${script}</script>`
      const result = analyzeSourceInWorker({ file, source, vueImportRoots: ['vue'], vue: { vueVersion } })
      expect(result).toEqual({
        ...analyzeProjectModuleContext(file, source),
        analysis: analyzeDoctorSourceTask({ file, source, vueVersion })
      })
    }
  })

  test('one-shot scans populate and restore disk facts without retaining graph or source snapshots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-one-shot-'))
    const file = join(root, 'App.vue')
    const text = `<script setup>import Panel from './Panel.vue'</script><template><Panel /></template>`
    const workspace = new DoctorSourceWorkspace({ retainFacts: false, readSource: async () => text })
    const options = { workspace, targetFiles: { root, files: [file], issues: [] }, cacheDirectory: join(root, 'cache') }
    try {
      expect(workspace.analyzeEntry(file, text, ['vue']).imports).toEqual(['./Panel.vue'])
      const cold = await scanDoctorSource(options)
      expect(cold.source.components[0]?.tag).toBe('Panel')
      const restored = await scanDoctorSource(options)
      expect(restored.source).toEqual(cold.source)
      expect(restored.cacheHits).toBe(1)
      expect(workspace.getStats()).toMatchObject({ parseCount: 1, factCacheHits: 0, factCacheEntries: 0, factCacheBytes: 0 })
    } finally {
      await workspace.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('only uncached entry bytes trigger parallel graph parsing, preserving Vue aliases', async () => {
    const workspace = new DoctorSourceWorkspace({
      createPool: async () => ({
        run: async () => { throw new Error('Unexpected source batch') },
        runEntry: async task => analyzeProjectModuleContext(task.file, task.source, { vueImportRoots: task.vueImportRoots }),
        destroy: async () => {}
      })
    })
    const source = `import { createApp } from 'runtime-vue'; import App from './App.vue'; createApp(App).mount('#app')`
    const workload = { pendingBytes: 0, minBytes: Buffer.byteLength(source) + 1 }
    const roots = ['runtime-vue']
    try {
      const first = await workspace.analyzeEntry('/app/main.ts', source, roots, undefined, workload)
      const warm = await workspace.analyzeEntry('/app/main.ts', source, roots, undefined, workload)
      expect(warm).toEqual(first)
      expect(workspace.getStats().workerPoolStarts).toBe(0)
      const next = await workspace.analyzeEntry('/app/other.ts', source, roots, undefined, workload)
      expect(next.applications[0]?.rootComponentImport).toBe('./App.vue')
      expect(workspace.getStats()).toMatchObject({ workerPoolStarts: 1, workerFallbacks: 0 })
      const other = await workspace.analyzeEntry('/app/other.ts', source, ['vue'], undefined, workload)
      expect(other.applications).toEqual([])
    } finally {
      await workspace.close()
    }
  })

  test('isolates oversized files from ordinary batches without changing report order', async () => {
    const root = '/fixture/batch'
    const files = ['First', 'Large', 'Last', 'Huge'].map(name => join(root, `${name}.vue`))
    const batches: string[][] = []
    const workspace = new DoctorSourceWorkspace({
      readSource: async file => `<template><Panel${files.indexOf(file)} /></template><!--${' '.repeat(files.indexOf(file) % 2 ? 150_000 : 1)}-->`,
      createPool: async () => ({
        run: async tasks => {
          batches.push(tasks.map(task => task.file))
          return tasks.map(task => analyzeDoctorSourceTask(task))
        },
        destroy: async () => {}
      })
    })
    try {
      const result = await scanDoctorSource({ targetFiles: { root, files, issues: [] }, workspace, parallel: true })
      expect(result.source.components.map(item => item.tag)).toEqual(['Panel0', 'Panel1', 'Panel2', 'Panel3'])
      expect(batches).toContainEqual([files[1]])
      expect(batches).toContainEqual([files[3]])
      expect(batches.flat().sort()).toEqual([...files].sort())
    } finally {
      await workspace.close()
    }
  })

  test('isolates entry facts and respects changes to Vue import roots', async () => {
    const workspace = new DoctorSourceWorkspace()
    const file = '/fixture/main.ts'
    const text = `import { createApp } from 'vue-alias'; import App from './App.vue'; createApp(App).mount('#app')`
    try {
      const first = workspace.analyzeEntry(file, text, ['vue-alias'])
      expect(first.applications).toHaveLength(1)
      first.applications.splice(0)
      expect(workspace.analyzeEntry(file, text, ['vue-alias']).applications).toHaveLength(1)
      expect(workspace.analyzeEntry(file, text, ['vue']).applications).toEqual([])
      workspace.invalidate(file)
      expect(workspace.getStats().factCacheEntries).toBe(0)
    } finally {
      await workspace.close()
    }
  })

  test('keeps a large source pass warm across alternating entry scans', async () => {
    const workspace = new DoctorSourceWorkspace()
    const handoff = new VueScriptHandoff()
    const entry = '/fixture/App.vue'
    const text = `<script setup>import Field from './Field.vue'</script>`
    const analysis = analyzeDoctorSourceTask({ file: '/fixture/util.ts', source: 'export const n = 1' })
    const files = Array.from({ length: 3_000 }, (_, index) => `/fixture/util${index}.ts`)
    try {
      workspace.analyzeEntry(entry, text, ['vue'], handoff)
      expect(handoff.take(entry, text)).toBeDefined()
      for (const file of files) {
        analysis.fileResult.file = file
        workspace.setFact(file, file, analysis)
      }
      for (let pass = 0; pass < 2; pass++) {
        expect(workspace.analyzeEntry(entry, text, ['vue'], handoff).imports).toEqual(['./Field.vue'])
        expect(handoff.take(entry, text)).toBeUndefined()
        for (const file of files) workspace.getFact(file)
      }
      expect(workspace.getStats()).toMatchObject({
        factCacheEntries: files.length + 1,
        factCacheHits: files.length * 2,
        factCacheMisses: 0
      })
    } finally {
      await workspace.close()
    }
  })

  test.each(['entries', 'bytes'])('retains graph and source hits under shared %s pressure', async limit => {
    const graph = ['/fixture/app/A.vue', '/fixture/app/B.vue']
    const text = '<script setup>import "./side-effect"</script>'
    const files = Array.from({ length: 8 }, (_, index) => `/fixture/lib/${index}.ts`)
    const analysis = analyzeDoctorSourceTask({ file: files[0]!, source: 'export const n = 1' })
    const sourceBytes = Buffer.byteLength(JSON.stringify(analysis))
    const probe = new DoctorSourceWorkspace()
    const entryBytes = graph.reduce((sum, file) =>
      sum + Buffer.byteLength(JSON.stringify(probe.analyzeEntry(file, text, ['vue']))), 0)
    await probe.close()
    const maxBytes = entryBytes + sourceBytes * 4
    const maxEntries = graph.length + 4
    const workspace = new DoctorSourceWorkspace(limit === 'entries' ? { maxEntries } : { maxBytes })
    try {
      for (let pass = 0; pass < 3; pass++) {
        const handoff = new VueScriptHandoff()
        for (const file of graph) {
          workspace.analyzeEntry(file, text, ['vue'], handoff)
          expect(Boolean(handoff.take(file, text))).toBe(pass === 0)
        }
        const before = workspace.getStats().factCacheHits
        for (const file of files) {
          const cached = workspace.getFact(file)
          if (cached) {
            expect(cached.fileResult.file).toBe(file)
          } else {
            analysis.fileResult.file = file
            workspace.setFact(file, file, analysis)
          }
        }
        const stats = workspace.getStats()
        expect(stats).toMatchObject({ factCacheEntries: maxEntries, factCacheBytes: maxBytes })
        if (pass > 0) expect(stats.factCacheHits).toBeGreaterThan(before)
      }
      workspace.invalidate('/fixture/app')
      expect(workspace.getStats()).toMatchObject({ factCacheEntries: 4, factCacheBytes: sourceBytes * 4 })
      workspace.invalidate()
      expect(workspace.getStats()).toMatchObject({ factCacheEntries: 0, factCacheBytes: 0 })
      workspace.analyzeEntry(graph[0]!, text, ['vue'])
      workspace.setFact(analysis.fileResult.file, analysis.fileResult.file, analysis)
    } finally {
      await workspace.close()
    }
    expect(workspace.getStats()).toMatchObject({ factCacheEntries: 0, factCacheBytes: 0 })
  })

  test('keys byte reads by decoded content across invalid UTF-8, BOM and multibyte input', async () => {
    const inputs = [Uint8Array.of(255), Buffer.from('\uFFFD'), Buffer.from('\uFEFF中文'), '\uFEFF中文']
    const workspace = new DoctorSourceWorkspace({ readSource: async () => inputs.shift()! })
    try {
      const invalid = await workspace.read('App.vue')
      const replacement = await workspace.read('App.vue')
      expect(invalid).toEqual({ ...replacement, invalidEncoding: true })
      expect(replacement.invalidEncoding).toBe(false)
      const bytes = await workspace.read('App.vue')
      expect(bytes).toEqual(await workspace.read('App.vue'))
      expect(bytes.source).toBe('\uFEFF中文')
    } finally {
      await workspace.close()
    }
  })

  test('re-reads source while reusing immutable content facts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-workspace-'))
    const cacheDirectory = await mkdtemp(join(tmpdir(), 'vue-doctor-workspace-cache-'))
    const file = join(root, 'App.vue')
    await writeFile(file, '<template><Field /></template>')
    const workspace = new DoctorSourceWorkspace()
    const targetFiles = { root, files: [file], issues: [] }

    const first = await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: false })
    first.source.fileResults[0]!.blocks[0]!.status = 'failed'
    first.source.components[0]!.tag = 'Mutated'
    const second = await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: false })

    expect(second).toMatchObject({ cacheHits: 1, cacheMisses: 0 })
    expect(second.source.fileResults[0]?.blocks[0]?.status).toBe('available')
    expect(second.source.components[0]?.tag).toBe('Field')
    expect(workspace.getStats()).toMatchObject({ sourceReads: 2, parseCount: 1 })
    const { factCacheBytes } = workspace.getStats()
    await workspace.close()

    const restored = new DoctorSourceWorkspace()
    try {
      const options = { targetFiles, workspace: restored, cacheDirectory, parallel: false }
      const fromDisk = await scanDoctorSource(options)
      fromDisk.source.components[0]!.tag = 'Changed'
      const fromMemory = await scanDoctorSource(options)
      expect(fromMemory.source.components[0]?.tag).toBe('Field')
      expect(restored.getStats()).toMatchObject({ factCacheBytes, parseCount: 0, factCacheHits: 1 })
    } finally {
      await restored.close()
    }
  })

  test('uses one authoritative target set including empty and failed discovery results', async () => {
    const readSource = vi.fn(async (file: string) => file.endsWith('.vue')
      ? '<template><div /></template>'
      : '.theme {}')
    const workspace = new DoctorSourceWorkspace({ readSource })
    const root = '/virtual/project'
    const vueFile = join(root, 'App.vue')
    const cssFile = join(root, 'theme.css')
    const issue = { kind: 'scope-not-found' as const, path: join(root, 'missing'), message: 'missing' }
    const selected = await scanDoctorSource({
      targetFiles: { root, files: [vueFile, cssFile], issues: [issue] },
      workspace,
      parallel: false
    })
    const empty = await scanDoctorSource({
      targetFiles: { root, files: [], issues: [issue] },
      workspace,
      parallel: false
    })

    expect(readSource).toHaveBeenCalledTimes(2)
    expect(selected.source.files).toEqual([vueFile])
    expect([...selected.sourceTexts.keys()]).toEqual([vueFile, cssFile])
    expect(selected.source.discoveryIssues).toEqual([issue])
    expect(empty.source).toMatchObject({ files: [], discoveryIssues: [issue] })
    await workspace.close()
  })

  test('derives Vue-only analysis profiles without reparsing script targets', async () => {
    const root = '/virtual/profile-project'
    const vueFile = join(root, 'App.vue')
    const scriptFile = join(root, 'utility.ts')
    const workspace = new DoctorSourceWorkspace({
      readSource: async (file) => file === vueFile
        ? '<template><button :disabled="true" /></template>'
        : 'export const value = 1'
    })
    const result = await scanDoctorSource({
      targetFiles: { root, files: [vueFile, scriptFile], issues: [] },
      workspace,
      parallel: false,
      analysisProfiles: [{ includeNativeElements: true, resolveConstants: true }]
    })

    expect(result.sourceFacts).toHaveLength(1)
    expect(result.sourceFacts[0]).toMatchObject({
      file: vueFile,
      options: { includeNativeElements: true, resolveConstants: true }
    })
    expect(result.sourceFacts[0]?.analysis.components[0]?.tag).toBe('button')
    expect(workspace.getStats().parseCount).toBe(2)
    await workspace.close()
  })

  test('persists fused Vue results before source scanning and restores them in a fresh workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-fused-'))
    const file = join(root, 'Panel.vue')
    const source = '<template><Panel v-html="html" /></template>'
    const cacheDirectory = join(root, 'cache')
    const writer = createSourceCacheWriter(cacheDirectory, 'graph')
    const workspace = new DoctorSourceWorkspace({
      createPool: async () => ({
        async run(tasks) { return tasks.map(task => analyzeDoctorSourceTask(task)) },
        async runEntry(task) {
          const result = analyzeSourceInWorker(task)
          if (Array.isArray(result)) throw new Error('Expected a graph result')
          return result
        },
        async destroy() {}
      })
    })
    try {
      await writeFile(file, source)
      const fact = await workspace.read(file)
      const context = await workspace.analyzeEntry(file, fact, ['vue'], undefined, {
        pendingBytes: 0, minBytes: 1,
        vue: { writer, sourceKeyFor, readSourceCache, vueVersion: '3.5.0' }
      })
      expect(context).not.toHaveProperty('analysis')
      await writer.finish()
      const restored = await scanDoctorSource({
        targetFiles: { root, files: [file], issues: [] }, cacheDirectory, vueVersion: '3.5.0'
      })
      expect(restored.cacheHits).toBe(1)
      expect(restored.diagnostics.map(d => d.code)).toContain('vue-security-restrict-v-html')
    } finally {
      await workspace.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('publishes a completed batch before the last parse and drains the disk cache before returning', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-pipeline-'))
    const files = ['First.vue', 'Second.vue'].map(name => join(root, name))
    const cacheDirectory = join(root, 'cache')
    const targetFiles = { root, files, issues: [] }
    // Large files are scheduled first even with a single worker. The smaller
    // first target must not block publication of the completed second target.
    const padding = ' '.repeat(150_000)
    let publishedBeforeLastParse = false
    const workspace = new DoctorSourceWorkspace({
      createPool: async () => ({
        async run(tasks) {
          if (tasks[0]?.file === files[0]) {
            await vi.waitFor(async () => {
              const entries = await readdir(cacheDirectory, { recursive: true })
              expect(entries.filter(name => name.endsWith('.cache'))).toHaveLength(1)
            })
            publishedBeforeLastParse = true
          }
          return tasks.map(task => analyzeDoctorSourceTask(task))
        },
        async destroy() {}
      })
    })
    try {
      await Promise.all(files.map((file, i) => writeFile(file, `<template><Panel${i} /></template><!--${i ? padding : ''}-->`)))
      const cold = await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: true })
      expect(publishedBeforeLastParse).toBe(true)
      expect(workspace.getStats().workerFallbacks).toBe(0)
      const warm = await scanDoctorSource({ targetFiles, cacheDirectory, parallel: false })
      expect(warm).toMatchObject({ cacheHits: 2, cacheMisses: 0 })
      expect(warm.source).toEqual(cold.source)
      expect(warm.source.components.map(item => item.tag)).toEqual(['Panel0', 'Panel1'])
    } finally {
      await workspace.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('idle retirement protects overlapping scans, drains before replacement and preserves cached facts', async () => {
    const gate = new EventEmitter()
    const file = '/fixture/App.vue'
    const task = { file, source: '<template><Panel /></template>' }
    let pools = 0
    const createPool = vi.fn(async () => {
      const first = ++pools === 1
      return {
        async run(tasks: DoctorSourceTask[]) {
          if (first) {
            gate.emit('running')
            await once(gate, 'finish')
          }
          return tasks.map(item => analyzeDoctorSourceTask(item))
        },
        async destroy() {
          if (first) {
            gate.emit('retiring')
            await once(gate, 'exit')
          }
        }
      }
    })
    const workspace = new DoctorSourceWorkspace({ createPool })
    const running = once(gate, 'running')
    const work = workspace.runWorkerTasks([task], () => [])
    await running
    expect(workspace.releaseIdleWorkers()).toBeUndefined()
    gate.emit('finish')
    const first = await work
    workspace.setFact('key', file, first.results[0]!)
    const retiring = once(gate, 'retiring')
    const release = workspace.releaseIdleWorkers()
    await retiring
    const next = workspace.runWorkerTasks([task], () => [])
    expect(createPool).toHaveBeenCalledTimes(1)
    gate.emit('exit')
    await release
    expect(await next).toEqual(first)
    expect(workspace.getFact('key')?.components[0]?.tag).toBe('Panel')
    expect(workspace.getStats()).toMatchObject({ workerPoolStarts: 2, workerFallbacks: 0 })
    await workspace.close()
  })

  test('closing during retirement waits for worker exit and destroys the pool once', async () => {
    const gate = new EventEmitter()
    const destroy = vi.fn(async () => {
      gate.emit('retiring')
      await once(gate, 'exit')
    })
    const workspace = new DoctorSourceWorkspace({
      createPool: async () => ({ run: async tasks => tasks.map(task => analyzeDoctorSourceTask(task)), destroy })
    })
    const task = { file: '/fixture/a.ts', source: 'export const a = 1' }
    await workspace.runWorkerTasks([task], () => [])
    const retiring = once(gate, 'retiring')
    const release = workspace.releaseIdleWorkers()
    await retiring
    const closing = workspace.close()
    gate.emit('exit')
    await Promise.all([release, closing])
    expect(destroy).toHaveBeenCalledTimes(1)
    await expect(workspace.runWorkerTasks([task], () => [])).rejects.toThrow(/closed/)
  })

  test('keeps a lazy worker pool across edits and destroys it once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-worker-workspace-'))
    const cacheDirectory = await mkdtemp(join(tmpdir(), 'vue-doctor-worker-cache-'))
    const file = join(root, 'App.vue')
    await writeFile(file, '<template><One /></template>')
    const run = vi.fn(async (tasks: DoctorSourceTask[]) => tasks.map(task => analyzeDoctorSourceTask(task)))
    const destroy = vi.fn(async () => undefined)
    const createPool = vi.fn(async () => ({ run, destroy }))
    const workspace = new DoctorSourceWorkspace({ createPool })
    const targetFiles = { root, files: [file], issues: [] }

    await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: true })
    await writeFile(file, '<template><Two /></template>')
    workspace.invalidate(file)
    await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: true })
    await workspace.close()
    await workspace.close()

    expect(createPool).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(workspace.getStats()).toMatchObject({ workerPoolStarts: 1, parseCount: 2 })
  })

  test('keeps mixed host and worker batches in target order when a worker fails', async () => {
    const root = '/virtual/mixed'
    const files = Array.from({ length: 6 }, (_, i) => join(root, `Panel${i}.vue`))
    const padding = ' '.repeat(190_000)
    const workspace = new DoctorSourceWorkspace({
      readSource: async file => `<template><Panel${files.indexOf(file)} /></template><!--${padding}-->`,
      createPool: async () => ({
        run: async () => { throw new Error('worker stopped') },
        destroy: async () => {}
      })
    })
    vi.stubEnv('VUE_DOCTOR_PARALLEL_THRESHOLD', '2')
    vi.stubEnv('VUE_DOCTOR_PARALLEL_MIN_BYTES', '1000000')
    try {
      const scan = await scanDoctorSource({ targetFiles: { root, files, issues: [] }, workspace })
      expect(scan.source.components.map(item => item.tag)).toEqual(files.map((_, i) => `Panel${i}`))
      expect(workspace.getStats()).toMatchObject({ parseCount: files.length, workerFallbacks: 1 })
    } finally {
      vi.unstubAllEnvs()
      await workspace.close()
    }
  })

  test('recovers parallel analysis on the next edit after the worker heap limit is exceeded', async () => {
    const root = '/virtual/worker-heap'
    const file = join(root, 'App.vue')
    const targetFiles = { root, files: [file], issues: [] }
    let source = '<template><One /></template>'
    let exhausted = false
    const workspace = new DoctorSourceWorkspace({
      readSource: async () => source,
      createPool: async () => ({
        async run(tasks) {
          if (!exhausted) {
            exhausted = true
            throw Object.assign(new Error('Worker heap limit exceeded'), { code: 'ERR_WORKER_OUT_OF_MEMORY' })
          }
          return tasks.map(task => analyzeDoctorSourceTask(task))
        },
        async destroy() {}
      })
    })
    try {
      const first = await scanDoctorSource({ targetFiles, workspace, parallel: true })
      expect(first.parallel).toBe(false)
      expect(first.source.components[0]?.tag).toBe('One')
      source = '<template><Two /></template>'
      const edited = await scanDoctorSource({ targetFiles, workspace, parallel: true })
      expect(edited.parallel).toBe(true)
      expect(edited.source.components[0]?.tag).toBe('Two')
      expect(workspace.getStats()).toMatchObject({ workerFallbacks: 1, parseCount: 2 })
    } finally {
      await workspace.close()
    }
  })

  test('falls back to serial analysis after a worker failure without recreating the pool', async () => {
    const root = '/virtual/worker-fallback'
    const file = join(root, 'App.vue')
    const cacheDirectory = await mkdtemp(join(tmpdir(), 'vue-doctor-worker-fallback-cache-'))
    let source = '<template><One /></template>'
    const createPool = vi.fn(async () => ({
      run: vi.fn(async () => { throw new Error('worker failed') }),
      destroy: vi.fn(async () => undefined)
    }))
    const workspace = new DoctorSourceWorkspace({
      createPool,
      readSource: async () => source
    })
    const targetFiles = { root, files: [file], issues: [] }

    const first = await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: true })
    source = '<template><Two /></template>'
    workspace.invalidate(file)
    const second = await scanDoctorSource({ targetFiles, workspace, cacheDirectory, parallel: true })

    expect(first.source.components[0]?.tag).toBe('One')
    expect(second.source.components[0]?.tag).toBe('Two')
    expect(createPool).toHaveBeenCalledTimes(1)
    expect(workspace.getStats()).toMatchObject({ workerFallbacks: 1, parseCount: 2 })
    await workspace.close()
  })

  test('bounds reusable facts by LRU entry count and byte size', async () => {
    const workspace = new DoctorSourceWorkspace({ maxEntries: 2, maxBytes: 1024 * 1024 })
    const analysis = analyzeDoctorSourceTask({ file: '/a.ts', source: 'export const a = 1' })
    workspace.setFact('a', '/a.ts', analysis)
    workspace.setFact('b', '/b.ts', analysis)
    expect(workspace.getFact('a')).toBeDefined()
    workspace.setFact('c', '/c.ts', analysis)
    expect(workspace.getStats()).toMatchObject({ factCacheEntries: 2 })
    expect(workspace.getFact('b')).toBeUndefined()
    expect(workspace.getFact('a')).toBeDefined()
    expect(workspace.getFact('c')).toBeDefined()

    const byteBounded = new DoctorSourceWorkspace({ maxEntries: 10, maxBytes: 1 })
    byteBounded.setFact('large', '/large.ts', analysis)
    expect(byteBounded.getStats()).toMatchObject({ factCacheEntries: 0, factCacheBytes: 0 })
    await workspace.close()
    await byteBounded.close()
  })
})
