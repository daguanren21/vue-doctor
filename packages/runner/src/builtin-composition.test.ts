import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { runDoctor } from './index.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'vue-doctor-builtin-'))
  roots.push(root)
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'example-app', dependencies: { vue: '^3.5.0', vite: '^8.0.0' } }))
  await writeFile(join(root, 'Example.vue'), '<script setup>debugger; const same = 1 == 2</script>\n<template><div /></template>')
  return root
}

test('ESLint is built in and explicitly selectable without an external rule pack', async () => {
  const root = await project()
  const report = await runDoctor({ root, config: { gitAttribution: false, rules: { 'eslint/no-debugger': 'error', 'eslint/eqeqeq': 'warning' } } })
  expect(report.diagnostics.filter(d => d.code.startsWith('eslint/')).map(d => [d.code, d.severity, d.rulePack])).toEqual([
    ['eslint/no-debugger', 'error', 'eslint'], ['eslint/eqeqeq', 'warning', 'eslint']
  ])
  expect(report.checks?.find(c => c.ruleCode === 'eslint/no-debugger')).toMatchObject({ status: 'checked', rulePack: 'eslint' })
  expect(report.rulePacks).toBeUndefined()
  expect(report.domainCoverage?.find(d => d.domain === 'vite')?.status).toBe('not-covered')
})

test('combines built-in and extension checks without exposing internal packs or sharing source mutations', async () => {
  const root = await project()
  const report = await runDoctor({ root, config: {
    gitAttribution: false,
    rules: { 'eslint/no-debugger': 'error' },
    rulePacks: [{
      name: 'example',
      rules: [{ code: 'example/file', title: 'File', description: 'Inspect a source file' }],
      run(context) {
        context.targetFiles!.files.splice(0)
        context.inventory.root = '/mutated'
        return {
          diagnostics: [], skippedChecks: [],
          checks: [{ ruleCode: 'example/file', status: 'checked', files: 1 }]
        }
      }
    }]
  } })
  expect(report.inventory.root).toBe(root)
  expect(report.run?.target.files).toEqual(['Example.vue'])
  expect(report.rulePacks?.map(pack => pack.name)).toEqual(['example'])
  expect(report.checks?.filter(check => ['eslint/no-debugger', 'example/file'].includes(check.ruleCode)))
    .toEqual([
      expect.objectContaining({ ruleCode: 'eslint/no-debugger', rulePack: 'eslint', status: 'checked' }),
      expect.objectContaining({ ruleCode: 'example/file', rulePack: 'example', status: 'checked' })
    ])
})

test('publishing a snapshot does not freeze extension-owned evidence and rule metadata', async () => {
  const root = await project()
  const rule = { code: 'example/check', title: 'Original', description: 'Custom check' }
  const evidence = { kind: 'example', message: 'Original' }
  const report = await runDoctor({ root, config: {
    gitAttribution: false,
    rulePacks: [{
      name: 'example', rules: [rule],
      run: () => ({
        diagnostics: [],
        skippedChecks: [{ ruleCode: rule.code, reason: 'missing-capability', required: true, evidence: [evidence] }]
      })
    }]
  } })
  rule.title = 'Changed'
  evidence.message = 'Changed'
  expect(report.rulePacks?.[0]?.rules[0]?.title).toBe('Original')
  expect(report.skippedChecks?.find(skip => skip.ruleCode === rule.code)?.evidence[0]?.message).toBe('Original')
})

test('default diagnostics leave optional ESLint rules disabled', async () => {
  const root = await project()
  const report = await runDoctor({ root, config: { gitAttribution: false } })
  expect(report.diagnostics.some(d => d.code.startsWith('eslint/'))).toBe(false)
  expect(report.checks?.filter(c => c.ruleCode.startsWith('eslint/')).every(c => c.status === 'disabled')).toBe(true)
  expect(report.rulePacks).toBeUndefined()
})

test('built-in ESLint participates in local suppression audit and still reports original findings', async () => {
  const root = await project()
  await writeFile(join(root, 'Example.vue'), '<script setup>\n// vue-doctor-disable-next-line eslint/no-debugger -- Example intentional pause\ndebugger;\n</script>')
  const report = await runDoctor({ root, config: { gitAttribution: false, rules: { 'eslint/no-debugger': 'warning' } } })
  expect(report.diagnostics.some(d => d.code === 'eslint/no-debugger')).toBe(false)
  expect(report.suppressionAudit).toHaveLength(1)
  expect(report.suppressionAudit?.[0]?.diagnostics[0]?.code).toBe('eslint/no-debugger')
})
