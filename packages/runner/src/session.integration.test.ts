import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DoctorRulePack } from '@daguanren21/vue-doctor-core'
import { describe, expect, test } from 'vitest'
import { createDoctorAnalysisSession, runDoctor } from './index.js'

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

describe('real Doctor analysis sessions', () => {
  test('keeps runtime checks scoped to the installed Vue of each target across runs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-runtime-'))
    const ruleCode = 'vue-watch-once-unsupported'
    const declaredVersion = '^2.7 || ^3.4'
    const config = { gitAttribution: false, eslint: { mode: 'off' as const } }
    const session = createDoctorAnalysisSession({ root, config })
    async function installVue(dir: string, version: string) {
      const pkg = join(dir, 'node_modules/vue')
      await mkdir(pkg, { recursive: true })
      await writeJson(join(pkg, 'package.json'), { name: 'vue', version })
    }
    try {
      const peer = join(root, 'peer')
      const legacy = join(root, 'legacy')
      const modern = join(root, 'modern')
      const appFile = (dir: string) => join(dir, 'App.vue')
      await writeJson(join(root, 'package.json'), { private: true })
      for (const dir of [legacy, modern, peer]) {
        await mkdir(dir)
        await writeJson(join(dir, 'package.json'), { peerDependencies: { vue: declaredVersion } })
        await writeFile(appFile(dir), `<script setup>import { ref, watch } from 'vue'; watch(ref(0), () => {}, { once: true })</script>`)
      }
      await installVue(legacy, '2.7.16')
      await installVue(modern, '3.5.13')
      const project = await runDoctor({ root: peer, config })
      expect(project.inventory.vue).toMatchObject({ source: 'declared', declaredVersion })
      expect(project.project.vueFramework).toBe('unknown')
      expect(project.project.vueVersion).toBeUndefined()
      expect(project.checks?.find(check => check.ruleCode === ruleCode)?.status).toBe('unavailable')
      expect(project.diagnostics.filter(d => d.code === ruleCode)).toEqual([])
      for (const dir of [legacy, modern]) {
        const report = await runDoctor({ root: dir, config })
        expect(report.checks?.find(check => check.ruleCode === ruleCode)).toMatchObject({ status: 'checked', files: 1 })
        expect(report.diagnostics.filter(d => d.code === ruleCode).map(d => d.file)).toEqual(dir === legacy ? [appFile(dir)] : [])
      }

      const mixed = await session.run()
      expect(mixed.checks?.find(check => check.ruleCode === ruleCode)).toMatchObject({ status: 'partial', files: 2 })
      expect(mixed.diagnostics.filter(d => d.code === ruleCode).map(d => d.file)).toEqual([appFile(legacy)])
      expect(mixed.skippedChecks?.filter(s => s.ruleCode === ruleCode)).toEqual([
        expect.objectContaining({ file: appFile(peer), required: true, reason: 'missing-capability' })
      ])

      await installVue(peer, '2.7.16')
      const installed = await session.run()
      expect(installed.checks?.find(check => check.ruleCode === ruleCode)).toMatchObject({ status: 'checked', files: 3 })
      expect(installed.skippedChecks?.filter(s => s.ruleCode === ruleCode)).toEqual([])
      expect(installed.diagnostics.filter(d => d.code === ruleCode).map(d => d.file).sort()).toEqual([appFile(legacy), appFile(peer)])
    } finally {
      await session.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('invalid bytes never poison a valid cached source with identical decoded text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-cached-encoding-'))
    const session = createDoctorAnalysisSession({ root, config: { gitAttribution: false, eslint: { mode: 'off' } } })
    try {
      const file = join(root, 'App.vue')
      const valid = '<template><span>�</span></template>'
      await writeFile(file, valid)
      const first = await session.run()
      expect(first.coverage.source.status).toBe('complete')
      await writeFile(file, Buffer.concat([Buffer.from('<template><span>'), Buffer.from([255]), Buffer.from('</span></template>')]))
      expect((await session.run()).coverage.source.failedFiles).toContainEqual(
        expect.objectContaining({ file, message: expect.stringContaining('UTF-8') })
      )
      await writeFile(file, valid)
      expect((await session.run()).coverage.source).toEqual(first.coverage.source)
      expect(session.getStats().source.factCacheHits).toBe(2)
    } finally {
      await session.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('shares each verified target read within a run but not across unannounced edits or read failures', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-snapshot-'))
    const src = join(root, 'src')
    const file = join(src, 'App.vue')
    await mkdir(src)
    await writeJson(join(root, 'package.json'), { dependencies: { vue: '3.5.39' } })
    await writeFile(join(src, 'main.ts'), `import { createApp } from 'vue'; import App from './App.vue'; createApp(App).mount('#app')`)
    await writeFile(file, '<template><div /></template>')
    await writeFile(join(src, 'View.vue'), '<template><div /></template>')
    let reads = 0
    const session = createDoctorAnalysisSession({
      root, files: [file], config: { gitAttribution: false, eslint: { mode: 'off' } }
    }, { sourceWorkspaceOptions: {
      readSource: async path => {
        if (path !== file) throw new Error('Unexpected non-target read')
        reads++
        if (reads === 2) throw new Error('Unavailable snapshot')
        return reads === 1
          ? `<script setup>import View from './View.vue'</script><template><View /></template>`
          : '<template><div /></template>'
      }
    } })
    try {
      const first = await session.run()
      expect(first.projectContext?.files).toContain(join(src, 'View.vue'))
      expect(first.coverage.source.scannedFileCount).toBe(1)
      const missing = await session.run()
      expect(missing.coverage.source.failedFiles).toContainEqual(expect.objectContaining({ file }))
      expect(missing.projectContext?.issues).toContainEqual(expect.objectContaining({ file, code: 'entry-parse-failed' }))
      const edited = await session.run()
      expect(edited.projectContext?.files).not.toContain(join(src, 'View.vue'))
      expect(edited.coverage.source.failedFiles).toEqual([])
      expect(reads).toBe(3)
    } finally {
      await session.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('refresh reuses unchanged facts, detects unannounced edits and still supports cold scans', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-refresh-'))
    const session = createDoctorAnalysisSession({ root, config: { gitAttribution: false, eslint: { mode: 'off' } } })
    try {
      await writeJson(join(root, 'package.json'), {})
      const file = join(root, 'App.vue')
      await writeFile(file, '<script setup>const x = 1</script>')
      await writeFile(join(root, 'Other.vue'), '<template><div /></template>')
      await session.run()
      session.invalidate([])
      expect(session.getLatestReport()).toBeUndefined()
      await writeFile(file, '<script setup>const x = ;</script>')
      expect((await session.run()).coverage.source.status).toBe('partial')
      expect(session.getStats()).toMatchObject({ generation: 1, source: { sourceReads: 4, parseCount: 3 } })
      session.invalidate()
      expect((await session.run()).coverage.source.status).toBe('partial')
      expect(session.getStats().source.parseCount).toBe(5)
    } finally {
      await session.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('retires superseded and deleted file facts without path hints or losing unchanged hits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-revisions-'))
    const session = createDoctorAnalysisSession({
      root, config: { gitAttribution: false, eslint: { mode: 'off' }, rules: { 'vue-security-restrict-v-html': 'error' } }
    })
    try {
      await writeJson(join(root, 'package.json'), { dependencies: { vue: '3.5.39' } })
      await writeFile(join(root, 'main.ts'), `import './App.vue'`)
      const file = join(root, 'App.vue')
      await writeFile(file, '<template><div v-html="text" /></template>')
      const first = await session.run()
      const initial = session.getStats().source
      for (let i = 0; i < 6; i++) {
        await writeFile(file, `<template><div>${i}</div></template>`)
        if (i % 2) session.invalidate([])
        const edited = await session.run()
        expect(edited.diagnostics.some(item => item.code === 'vue-security-restrict-v-html')).toBe(false)
        expect(session.getStats().source.factCacheEntries).toBe(initial.factCacheEntries)
      }
      expect(session.getStats().source.parseCount).toBe(initial.parseCount + 6)
      expect(first.diagnostics.some(item => item.code === 'vue-security-restrict-v-html')).toBe(true)
      await rm(file)
      await session.run()
      expect(session.getStats().source.factCacheEntries).toBe(initial.factCacheEntries - 2)
      await writeFile(file, '<template><div>5</div></template>')
      await session.run()
      expect(session.getStats().source.parseCount).toBe(initial.parseCount + 7)
    } finally {
      await session.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('reloads executable config and changed source on every completed run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-real-session-'))
    await mkdir(join(root, 'src'), { recursive: true })
    await writeJson(join(root, 'package.json'), {})
    const policy = join(root, 'policy.mjs')
    await writeFile(policy, 'export const failOn = "warning"\n')
    await writeFile(join(root, 'doctor.config.mjs'), `import { failOn } from './policy.mjs'
export default { failOn, gitAttribution: false }
`)
    const source = join(root, 'src/App.vue')
    await writeFile(source, '<script setup lang="ts">const = broken</script><template><div /></template>')
    const resolved: Array<string | undefined> = []
    const session = createDoctorAnalysisSession({
      root,
      scope: 'src',
      onConfigResolved: (config) => resolved.push(config.failOn)
    })

    const first = await session.run()
    expect(first.coverage.source.status).toBe('partial')
    expect(Object.isFrozen(first)).toBe(true)

    await writeFile(policy, 'export const failOn = "error"\n')
    await writeFile(source, '<script setup lang="ts">const valid = true</script><template><div /></template>')
    const second = await session.run()

    expect(second.coverage.source.status).toBe('complete')
    expect(resolved).toEqual(['warning', 'error'])
    const stats = session.getStats()
    expect(stats).toMatchObject({
      runsStarted: 2,
      runsCompleted: 2,
      lastRun: {
        generation: 0,
        phases: {
          config: expect.any(Number),
          sourceAnalysis: expect.any(Number),
          report: expect.any(Number)
        },
        peakRssBytes: expect.any(Number)
      },
      source: { sourceReads: 2, parseCount: 2 }
    })
    expect(stats.lastRun?.totalMilliseconds).toBeGreaterThanOrEqual(0)
    await session.close()
  })

  test('revalidates transitive component declarations after an edit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-session-contract-'))
    const libraryRoot = join(root, 'node_modules/example-ui')
    const vueRoot = join(root, 'node_modules/vue')
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(libraryRoot, { recursive: true })
    await mkdir(vueRoot, { recursive: true })
    await writeJson(join(root, 'package.json'), {
      dependencies: { vue: '^3.5.0', 'example-ui': '^1.0.0' }
    })
    await writeJson(join(vueRoot, 'package.json'), { name: 'vue', version: '3.5.39' })
    await writeJson(join(libraryRoot, 'package.json'), {
      name: 'example-ui',
      version: '1.0.0',
      types: './index.d.ts'
    })
    await writeFile(join(libraryRoot, 'index.d.ts'), "export { ExampleButton } from './button'\n")
    const declaration = join(libraryRoot, 'button.d.ts')
    await writeFile(declaration, 'export declare const ExampleButton: { new(): { $props: { required: string } } }\n')
    await writeFile(join(root, 'src/App.vue'), `<script setup lang="ts">
import { ExampleButton } from 'example-ui'
</script><template><ExampleButton ghost /></template>`)
    const session = createDoctorAnalysisSession({ root, config: { gitAttribution: false } })

    const other = join(root, 'src/Other.vue')
    const template = `<script setup>import { ExampleButton } from 'example-ui'</script><template><ExampleButton /></template>`
    await writeFile(other, template)
    const before = await session.run()
    expect(before.diagnostics.filter(item => item.code === 'component-prop-required-missing')).toHaveLength(2)
    expect(session.getStats().componentChecks).toEqual({ hits: 0, misses: 2 })
    const single = await runDoctor({ root, config: { gitAttribution: false } })
    expect(Object.isFrozen(single)).toBe(true)
    expect(single).toEqual(before)
    const warm = await session.run()
    expect(warm).toEqual(before)
    expect(session.getStats().componentChecks).toEqual({ hits: 2, misses: 2 })
    await writeFile(other, template.replace('Button />', 'Button required="ok" />'))
    const edited = await session.run()
    expect(edited.diagnostics.filter(item => item.code === 'component-prop-required-missing').map(item => item.file))
      .toEqual([join(root, 'src/App.vue')])
    expect(session.getStats().componentChecks).toEqual({ hits: 3, misses: 3 })
    await writeFile(declaration, `export declare const ExampleButton: {
  new(): { $props: { required?: string } }
}\n`)
    session.invalidate(declaration)
    const after = await session.run()

    expect(after.diagnostics.some((item) => item.code === 'component-prop-required-missing')).toBe(false)
    expect(session.getStats().componentChecks).toEqual({ hits: 3, misses: 5 })
    session.invalidate()
    const cold = await session.run()
    expect(cold.checks).toEqual(after.checks)
    expect(cold.skippedChecks).toEqual(after.skippedChecks)
    expect(session.getStats().componentChecks).toEqual({ hits: 3, misses: 7 })
    await session.close()
  })

  test('discovers versioned external documents from a nested consuming package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-session-external-'))
    const nested = join(root, 'packages/modern')
    const vueRoot = join(nested, 'node_modules/vue')
    const cssFile = join(nested, 'style.css')
    await mkdir(vueRoot, { recursive: true })
    await writeJson(join(root, 'package.json'), { private: true })
    await writeJson(join(nested, 'package.json'), { dependencies: { vue: '^3.5.0' } })
    await writeJson(join(vueRoot, 'package.json'), { name: 'vue', version: '3.5.39' })
    await writeFile(cssFile, '.modern {}')
    let received: string[] = []
    const pack: DoctorRulePack = {
      name: 'modern-css',
      sourceExtensions: ['.css'],
      rules: [{
        code: 'modern-css/check',
        title: 'Modern CSS',
        description: 'Checks Vue 3 CSS.',
        applicability: { vue: { only: 3, minimumMinor: 5 } }
      }],
      run(context) {
        received = context.documents?.map((document) => document.file) ?? []
        return {
          diagnostics: [],
          skippedChecks: [],
          checks: [{ ruleCode: 'modern-css/check', status: 'checked' }]
        }
      }
    }

    const result = await runDoctor({
      root,
      files: [cssFile],
      config: { gitAttribution: false, rulePacks: [pack] }
    })

    expect(received).toEqual([cssFile])
    expect(result.run?.target.files).toEqual(['packages/modern/style.css'])
    expect(result.rulePacks?.[0]?.checks?.find((check) => check.ruleCode === 'modern-css/check')?.status)
      .toBe('checked')
  })

  test('does not derive source profiles for a pack whose rules are all disabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vue-doctor-session-disabled-profile-'))
    await mkdir(join(root, 'src'), { recursive: true })
    await writeJson(join(root, 'package.json'), {})
    await writeFile(join(root, 'src/App.vue'), '<template><button /></template>')
    const disabledPack: DoctorRulePack = {
      name: 'disabled-profile',
      sourceAnalysisProfiles: [{ includeNativeElements: true, resolveConstants: true }],
      rules: [{
        code: 'disabled-profile/check',
        title: 'Disabled profile',
        description: 'Must not derive enriched source facts while disabled.'
      }],
      run() {
        throw new Error('The disabled pack must not execute.')
      }
    }
    let observedFactCount = -1
    const observerPack: DoctorRulePack = {
      name: 'profile-observer',
      rules: [{
        code: 'profile-observer/check',
        title: 'Profile observer',
        description: 'Observes source facts produced for active packs.'
      }],
      run(context) {
        observedFactCount = context.sourceFacts?.length ?? 0
        return {
          diagnostics: [],
          skippedChecks: [],
          checks: [{ ruleCode: 'profile-observer/check', status: 'checked' }]
        }
      }
    }

    await runDoctor({
      root,
      scope: 'src',
      config: {
        gitAttribution: false,
        rules: { 'disabled-profile/check': 'off' },
        rulePacks: [disabledPack, observerPack]
      }
    })

    expect(observedFactCount).toBe(0)
  })
})
