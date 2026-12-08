import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Diagnostic, DoctorReport } from '@daguanren21/vue-doctor-core'
import { afterAll, describe, expect, test } from 'vitest'
import { InspectorProtocolError, type InspectorEditor } from './protocol.js'
import { InspectorReportStore } from './report-store.js'

const temporaryRoots: string[] = []

afterAll(async () => {
  await Promise.all(temporaryRoots.map(root => rm(root, { recursive: true, force: true })))
})

describe('InspectorReportStore', () => {
  test('exposes project ESLint rule metadata even when no findings exist', () => {
    const input = report('/workspace')
    input.ruleCatalogs = [{
      name: 'eslint',
      rules: [{
        code: 'eslint/team/no-var',
        title: 'Use block-scoped declarations',
        description: 'The project custom rule requires let or const.',
        domain: 'conventions',
        tags: ['eslint', 'project'],
        verification: 'static'
      }]
    }]
    input.checks = [{ ruleCode: 'eslint/team/no-var', rulePack: 'eslint', status: 'checked', files: 2 }]
    const store = new InspectorReportStore({ initialReport: input })
    const snapshotId = store.getSnapshot().snapshotId

    expect(store.queryRules({ snapshotId, pack: 'eslint', query: 'block-scoped' })).toMatchObject({
      total: 1,
      items: [{
        code: 'eslint/team/no-var',
        name: 'Use block-scoped declarations',
        pack: 'eslint',
        summary: 'The project custom rule requires let or const.',
        status: 'checked',
        findingCount: 0,
        verification: 'static',
        tags: ['eslint', 'project']
      }]
    })
    const exported = JSON.parse(store.exportReport({ snapshotId, format: 'json' }).content)
    expect(exported.ruleCatalogs).toEqual(input.ruleCatalogs)
  })

  test('pages long evidence and nested audit diagnostics while retaining complete exports', () => {
    const input = report('/workspace', [diagnostic({ evidence: Array.from({ length: 10_003 }, (_, line) => ({ kind: 'source', file: '/workspace/a.vue', line: line + 1 })) })])
    input.suppressionAudit = [{
      status: 'applied', ruleCode: 'fixture/suppressed', reason: 'Reviewed exception.',
      directive: { text: '// vue-doctor-disable-next-line fixture/suppressed -- Reviewed exception.', mode: 'next-line', location: { file: '/workspace/a.vue', precision: 'line', start: { line: 1 } } },
      diagnostics: Array.from({ length: 10_003 }, (_, index) => diagnostic({ message: `Suppressed finding ${index}` }))
    }]
    const store = new InspectorReportStore({ initialReport: input })
    const snapshotId = store.getSnapshot().snapshotId
    const id = store.queryFindings({ snapshotId }).items[0]!.id
    expect(store.getFinding({ snapshotId, id })).toMatchObject({ evidenceTotal: 10_003, evidenceOffset: 0, evidenceLimit: 20 })
    expect(store.getFinding({ snapshotId, id }).evidence).toHaveLength(20)
    expect(store.getFinding({ snapshotId, id, evidenceOffset: 10_000 }).evidence).toHaveLength(3)
    expect(() => store.getFinding({ snapshotId, id, evidenceLimit: 101 })).toThrow(InspectorProtocolError)
    const audit = store.queryAudit({ snapshotId }).items[0]!
    expect(audit.diagnosticTotal).toBe(10_003)
    expect(audit.diagnostics).toHaveLength(0)
    expect(store.getAudit({ snapshotId, id: audit.id }).diagnostics).toHaveLength(20)
    expect(store.queryAudit({ snapshotId, query: 'finding 10002' }).total).toBe(1)
    expect(store.getAudit({ snapshotId, id: audit.id, diagnosticOffset: 10_000 }).diagnostics).toHaveLength(3)
    expect(() => store.getAudit({ snapshotId, id: audit.id, diagnosticLimit: 101 })).toThrow(InspectorProtocolError)
    const exported = JSON.parse(store.exportReport({ snapshotId, format: 'json' }).content)
    expect(exported.diagnostics[0].evidence).toHaveLength(10_003)
    expect(exported.suppressionAudit[0].diagnostics).toHaveLength(10_003)
  })
  test('pages unfiltered findings in report order through and beyond the end', () => {
    const ids = ['z', 'b', 'y', 'a', 'x']
    const store = new InspectorReportStore({ initialReport: report('/workspace', ids.map(id => diagnostic({ id }))) })
    const snapshotId = store.getSnapshot().snapshotId
    for (const [offset, expected] of [[0, ['z', 'b']], [2, ['y', 'a']], [4, ['x']], [5, []], [8, []]] as const) {
      const page = store.queryFindings({ snapshotId, offset, limit: 2, query: '  ', includeSuggestions: true })
      expect(page).toMatchObject({ snapshotId, offset, limit: 2, total: 5 })
      expect(page.items.map(item => item.id)).toEqual(expected)
    }
  })

  test('distinguishes absent filters from empty and restrictive filters', () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace', [
      diagnostic({ id: 'first' }), diagnostic({ id: 'second', severity: 'error' })
    ]) })
    const snapshotId = store.getSnapshot().snapshotId
    expect(store.queryFindings({ snapshotId, severity: 'error' })).toMatchObject({ total: 1, items: [{ id: 'second' }] })
    for (const key of ['domain', 'rule', 'package', 'source', 'file'] as const) {
      expect(store.queryFindings({ snapshotId, [key]: '' })).toMatchObject({ total: 0, items: [] })
    }
    for (const key of ['severity', 'confidence'] as const) {
      expect(() => store.queryFindings({ snapshotId, [key]: [] })).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
    }
  })

  test('keeps cached query projections immutable between callers', () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace', [diagnostic({ message: 'original' })]) })
    const snapshotId = store.getSnapshot().snapshotId
    const first = store.queryFindings({ snapshotId }).items.pop()!
    expect(Object.isFrozen(first)).toBe(true)
    expect(() => { first.message = 'mutated' }).toThrow()
    expect(store.queryFindings({ snapshotId }).items[0]!.message).toBe('original')
  })
  test('remediation suggestions never hide real contract violations', () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace', [
      diagnostic({ code: 'component-event-unsupported', fixes: [{ title: 'Use a declared event', kind: 'suggestion' }] }),
      diagnostic({ code: 'vue-prefer-use-template-ref', fixes: [{ title: 'Use useTemplateRef', kind: 'suggestion' }] }),
      diagnostic({ code: 'vue-prefer-define-model', fixes: [{ title: 'Use defineModel', kind: 'suggestion' }] })
    ]) })
    const snapshotId = store.getSnapshot().snapshotId
    expect(store.queryFindings({ snapshotId, includeSuggestions: false })).toMatchObject({ total: 1, items: [{ ruleCode: 'component-event-unsupported', hasSuggestions: true }] })
    expect(store.queryFindings({ snapshotId, includeSuggestions: true }).total).toBe(3)
  })
  test('a failed transport observer cannot interrupt a scan or another mount', async () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace'), run: async () => report('/workspace', [diagnostic({ message: 'next' })]) })
    const states: string[] = []
    store.onStateChange(() => { throw new Error('transport closed') })
    store.onStateChange((state) => { states.push(state.status) })
    await store.run()
    expect(states).toEqual(['running', 'idle'])
    expect(store.getSnapshot().counts.findings).toBe(1)
    expect(store.getSharedState().status).toBe('idle')
  })
  test('a rerun cannot move source authorization into another project', async () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace'), run: async () => report('/different-project') })
    const original = store.getSnapshot().snapshotId
    await expect(store.run()).rejects.toThrow('project root changed')
    expect(store.getSnapshot().snapshotId).toBe(original)
    expect(store.getSharedState().status).toBe('error')
  })
  test('uses a deterministic snapshot identity and preserves full anonymous legacy cardinality', () => {
    const diagnostics = Array.from({ length: 36_000 }, (_, index) => diagnostic({
      code: `anonymous/rule-${index}`,
      message: `Anonymous finding ${index}`,
      file: `/workspace/src/file-${index % 100}.vue`,
      evidence: [{ kind: 'source', file: `/workspace/src/file-${index % 100}.vue`, line: index + 1 }]
    }))
    const first = new InspectorReportStore({ initialReport: report('/workspace', diagnostics) })
    const second = new InspectorReportStore({ initialReport: structuredClone(report('/workspace', diagnostics)) })

    expect(first.getSnapshot().snapshotId).toBe(second.getSnapshot().snapshotId)
    const snapshot = first.getSnapshot()
    const snapshotId = snapshot.snapshotId
    const firstPage = first.queryFindings({ snapshotId, offset: 0, limit: 137 })
    const lastPage = first.queryFindings({ snapshotId, offset: 35_980, limit: 100 })

    expect(firstPage).toMatchObject({ offset: 0, limit: 137, total: 36_000 })
    expect(firstPage.items).toHaveLength(137)
    expect(lastPage.items).toHaveLength(20)
    expect(new Set([...firstPage.items, ...lastPage.items].map(item => item.id)).size).toBe(157)
    expect(snapshot.facets.rules).toHaveLength(200)
    expect(snapshot.facetTruncated.rules).toBe(true)
    expect(first.queryFindings({ snapshotId, rule: 'anonymous/rule-35999' })).toMatchObject({ total: 1 })
    expect(first.queryFindings({ snapshotId, rule: 'anonymous/missing' })).toMatchObject({ total: 0 })
    expect(first.queryFindings({ snapshotId, query: 'anonymous finding 35999' })).toMatchObject({ total: 1 })
  })

  test('preserves canonical snapshot and finding identities for escaped text and reordered object keys', () => {
    const anonymous = diagnostic({
      message: 'Escaped \n\t"\\😀\ud800', file: '/workspace/src/App.vue',
      evidence: [{ kind: 'source', file: '/workspace/src/App.vue', line: 2, message: 'Evidence\n😀' }],
      fixes: [{ title: 'Fix\t"', kind: 'suggestion' }], tags: ['alpha', '😀']
    })
    const reordered: Diagnostic = {
      tags: ['alpha', '😀'], fixes: [{ kind: 'suggestion', title: 'Fix\t"' }],
      evidence: [{ message: 'Evidence\n😀', line: 2, file: '/workspace/src/App.vue', kind: 'source' }],
      file: '/workspace/src/App.vue', message: 'Escaped \n\t"\\😀\ud800',
      confidence: 'high', severity: 'warning', code: 'fixture/rule', id: undefined
    }
    const explicit = diagnostic({ id: 'vd1:stable', message: 'Explicit finding' })
    const input = report('/workspace', [anonymous, reordered, explicit])
    const first = new InspectorReportStore({ initialReport: input })
    const second = new InspectorReportStore({ initialReport: report('/workspace', [reordered, anonymous, explicit]) })
    const snapshotId = first.getSnapshot().snapshotId

    expect(snapshotId).toBe('vds1:bdc6db000b7741d3e2677b783249f9d9')
    expect(second.getSnapshot().snapshotId).toBe(snapshotId)
    expect(first.queryFindings({ snapshotId }).items.map(item => item.id)).toEqual([
      'legacy:1c019ad105bd88796c524e97d7337f56',
      'legacy:1c019ad105bd88796c524e97d7337f56#2',
      'vd1:stable'
    ])

    const changed = structuredClone(input)
    changed.diagnostics[0]!.tags = [...changed.diagnostics[0]!.tags!].reverse()
    const changedStore = new InspectorReportStore({ initialReport: changed })
    expect(changedStore.getSnapshot().snapshotId).toBe('vds1:841dbfe975b0b25e74a3fd26c30aa4e5')
    expect(first.getFinding({ snapshotId, id: 'legacy:1c019ad105bd88796c524e97d7337f56' }).tags).toEqual(['alpha', '😀'])
  })

  test('keeps anonymous identities isolated across report mutations and rescans with shared diagnostics', async () => {
    const shared = diagnostic({ message: 'before' })
    const input = report('/workspace', [shared, shared])
    const store = new InspectorReportStore({ initialReport: input, run: async () => input })
    const before = store.getSnapshot()
    const beforeItems = store.queryFindings({ snapshotId: before.snapshotId }).items
    expect(beforeItems[1]!.id).toBe(`${beforeItems[0]!.id}#2`)

    shared.message = 'after'
    expect(store.getFinding({ snapshotId: before.snapshotId, id: beforeItems[0]!.id }).message).toBe('before')
    await store.run({ snapshotId: before.snapshotId })
    const after = store.getSnapshot()
    const afterItems = store.queryFindings({ snapshotId: after.snapshotId }).items

    expect(after.snapshotId).not.toBe(before.snapshotId)
    expect(after.counts.findings).toBe(2)
    expect(afterItems.map(item => item.message)).toEqual(['after', 'after'])
    expect(afterItems[0]!.id).not.toBe(beforeItems[0]!.id)
    expect(afterItems[1]!.id).toBe(`${afterItems[0]!.id}#2`)
    expect(beforeItems.map(item => item.message)).toEqual(['before', 'before'])
    expect(() => store.queryFindings({ snapshotId: before.snapshotId })).toThrowError(expect.objectContaining({ code: 'stale-snapshot' }))
  })

  test('keeps duplicate legacy findings addressable with stable unique ids', () => {
    const duplicate = diagnostic({ code: 'fixture/duplicate', message: 'same' })
    const first = new InspectorReportStore({ initialReport: report('/workspace', [duplicate, structuredClone(duplicate)]) })
    const second = new InspectorReportStore({ initialReport: report('/workspace', [duplicate, structuredClone(duplicate)]) })
    const firstSnapshot = first.getSnapshot()
    const secondSnapshot = second.getSnapshot()
    const firstItems = first.queryFindings({ snapshotId: firstSnapshot.snapshotId }).items
    const secondItems = second.queryFindings({ snapshotId: secondSnapshot.snapshotId }).items

    expect(firstItems.map(item => item.id)).toEqual(secondItems.map(item => item.id))
    expect(new Set(firstItems.map(item => item.id)).size).toBe(2)
    expect(Object.isFrozen(first.getReport(firstSnapshot.snapshotId))).toBe(true)
    expect(Object.isFrozen(first.getReport(firstSnapshot.snapshotId).diagnostics)).toBe(true)
  })

  test('rejects cross-generation reads after a successful rerun', async () => {
    const initial = report('/workspace', [diagnostic({ code: 'fixture/old', message: 'old' })])
    const next = report('/workspace', [diagnostic({ code: 'fixture/new', message: 'new' })])
    const store = new InspectorReportStore({ initialReport: initial, run: async () => next })
    const oldId = store.getSnapshot().snapshotId

    const result = await store.run({ snapshotId: oldId })

    expect(result.snapshotId).not.toBe(oldId)
    expect(() => store.queryFindings({ snapshotId: oldId })).toThrowError(expect.objectContaining({ code: 'stale-snapshot' }))
    expect(store.queryFindings({ snapshotId: store.getSnapshot().snapshotId })).toMatchObject({ total: 1, items: [{ ruleCode: 'fixture/new' }] })
  })

  test('coalesces concurrent runs into one host callback', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    let calls = 0
    const next = report('/workspace', [diagnostic({ message: 'after' })])
    const store = new InspectorReportStore({
      initialReport: report('/workspace'),
      run: async () => {
        calls++
        await pending
      },
      getReport: () => next
    })

    const first = store.run()
    const second = store.run()
    expect(store.getSharedState().status).toBe('running')
    finish()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(calls).toBe(1)
    expect(firstResult.accepted).toBe(true)
    expect(secondResult.accepted).toBe(false)
    expect(firstResult.snapshotId).toBe(secondResult.snapshotId)
  })

  test('preserves the last good snapshot and publishes the rerun error', async () => {
    const store = new InspectorReportStore({
      initialReport: report('/workspace', [diagnostic({ message: 'last good' })]),
      run: async () => { throw new Error('scan failed safely') }
    })
    const before = store.getSnapshot().snapshotId

    await expect(store.run()).rejects.toMatchObject({ code: 'run-failed', message: 'scan failed safely' })

    expect(store.getSnapshot().snapshotId).toBe(before)
    expect(store.getSharedState()).toMatchObject({ status: 'error', error: 'scan failed safely', snapshotId: before })
    expect(store.queryFindings({ snapshotId: before }).total).toBe(1)
  })

  test('exposes suppression audit without mixing suppressed findings into the active result', () => {
    const suppressed = diagnostic({ code: 'fixture/suppressed', message: 'reviewed exception', file: '/workspace/src/a.ts' })
    const input = report('/workspace')
    input.suppressionAudit = [{
      status: 'applied',
      ruleCode: 'fixture/suppressed',
      reason: 'Reviewed by the owning team.',
      directive: {
        text: '// vue-doctor-disable-next-line fixture/suppressed -- Reviewed by the owning team.',
        mode: 'next-line',
        location: { file: '/workspace/src/a.ts', precision: 'line', start: { line: 1 } }
      },
      diagnostics: [suppressed]
    }]
    const store = new InspectorReportStore({ initialReport: input })
    const snapshot = store.getSnapshot()
    const audit = store.queryAudit({ snapshotId: snapshot.snapshotId })

    expect(snapshot.counts).toMatchObject({ findings: 0, suppressed: 1 })
    expect(audit.items[0]).toMatchObject({ status: 'applied', ruleCode: 'fixture/suppressed', diagnosticTotal: 1, diagnostics: [] })
    expect(store.getAudit({ snapshotId: snapshot.snapshotId, id: audit.items[0]!.id }).diagnostics).toEqual([expect.objectContaining({ message: 'reviewed exception' })])
  })

  test('validates source actions against the report root before calling host services', async () => {
    const root = await temporaryRoot('vue-doctor-inspector-root-')
    const outside = await temporaryRoot('vue-doctor-inspector-outside-')
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'inside.ts'), 'first\nsecond\nthird\n', 'utf8')
    await writeFile(join(outside, 'outside.ts'), 'private\n', 'utf8')
    let openCalls = 0
    let openedEditor: InspectorEditor | undefined
    const insideStore = new InspectorReportStore({
      initialReport: report(root, [diagnostic({ file: join(root, 'src', 'inside.ts'), evidence: [{ kind: 'source', file: join(root, 'src', 'inside.ts'), line: 2 }] })]),
      source: { openEditor: async request => { openCalls++; openedEditor = request.editor } }
    })
    const insideSnapshot = insideStore.getSnapshot()
    const insideFinding = insideStore.queryFindings({ snapshotId: insideSnapshot.snapshotId }).items[0]!

    await expect(insideStore.getSnippet({ snapshotId: insideSnapshot.snapshotId, id: insideFinding.id, contextLines: 1 }))
      .resolves.toMatchObject({ content: 'first\nsecond\nthird', highlightLine: 2 })
    await expect(insideStore.openEditor({ snapshotId: insideSnapshot.snapshotId, id: insideFinding.id }))
      .resolves.toMatchObject({ ok: true })
    expect(openCalls).toBe(1)
    expect(openedEditor).toBe('vscode')
    await expect(insideStore.openEditor({ snapshotId: insideSnapshot.snapshotId, id: insideFinding.id, editor: 'webstorm' }))
      .resolves.toMatchObject({ ok: true })
    expect(openedEditor).toBe('webstorm')
    for (const editor of ['sublime', 'system']) {
      await expect(insideStore.openEditor({ snapshotId: insideSnapshot.snapshotId, id: insideFinding.id, editor: editor as InspectorEditor }))
        .rejects.toMatchObject({ code: 'invalid-request' })
    }
    expect(openCalls).toBe(2)

    const outsideStore = new InspectorReportStore({
      initialReport: report(root, [diagnostic({ file: join(outside, 'outside.ts') })]),
      source: { openEditor: async () => { openCalls++ } }
    })
    const outsideSnapshot = outsideStore.getSnapshot()
    const outsideFinding = outsideStore.queryFindings({ snapshotId: outsideSnapshot.snapshotId }).items[0]!
    await expect(outsideStore.openEditor({ snapshotId: outsideSnapshot.snapshotId, id: outsideFinding.id }))
      .rejects.toMatchObject({ code: 'outside-root' })
    expect(openCalls).toBe(2)
  })

  test('never labels delayed source action responses with a newer snapshot', async () => {
    const root = await temporaryRoot('vue-doctor-inspector-race-')
    await mkdir(join(root, 'src'), { recursive: true })
    const file = join(root, 'src', 'race.ts')
    await writeFile(file, 'race\n', 'utf8')
    let generation = 0
    let editorLaunches = 0
    let releaseSnippet!: () => void
    let releaseEditor!: () => void
    let snippetStarted!: () => void
    let editorStarted!: () => void
    const snippetStart = new Promise<void>(resolve => { snippetStarted = resolve })
    const editorStart = new Promise<void>(resolve => { editorStarted = resolve })
    const snippetWait = new Promise<void>(resolve => { releaseSnippet = resolve })
    const editorWait = new Promise<void>(resolve => { releaseEditor = resolve })
    const makeReport = () => report(root, [diagnostic({
      message: `generation ${generation}`,
      file,
      evidence: [{ kind: 'source', file, line: 1 }]
    })])
    const store = new InspectorReportStore({
      initialReport: makeReport(),
      run: async () => {
        generation++
        return makeReport()
      },
      source: {
        async getSnippet() {
          snippetStarted()
          await snippetWait
          return { file, startLine: 1, endLine: 1, language: 'typescript', content: 'race', highlightLine: 1 }
        },
        async openEditor() {
          editorLaunches++
          editorStarted()
          await editorWait
        }
      }
    })
    const firstSnapshot = store.getSnapshot()
    const firstFinding = store.queryFindings({ snapshotId: firstSnapshot.snapshotId }).items[0]!
    const delayedSnippet = store.getSnippet({ snapshotId: firstSnapshot.snapshotId, id: firstFinding.id })
    await snippetStart
    await store.run()
    releaseSnippet()
    await expect(delayedSnippet).rejects.toMatchObject({ code: 'stale-snapshot' })

    const secondSnapshot = store.getSnapshot()
    const secondFinding = store.queryFindings({ snapshotId: secondSnapshot.snapshotId }).items[0]!
    const delayedEditor = store.openEditor({ snapshotId: secondSnapshot.snapshotId, id: secondFinding.id })
    await editorStart
    await store.run()
    releaseEditor()
    await expect(delayedEditor).resolves.toEqual({ snapshotId: secondSnapshot.snapshotId, ok: true })
    const third = store.getSnapshot()
    const thirdFinding = store.queryFindings({ snapshotId: third.snapshotId }).items[0]!
    const preLaunchRace = store.openEditor({ snapshotId: third.snapshotId, id: thirdFinding.id })
    await store.run()
    await expect(preLaunchRace).rejects.toMatchObject({ code: 'stale-snapshot' })
    expect(editorLaunches).toBe(1)
  })

  test('pairs one exact Agent session and wakes its bounded review wait', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const store = new InspectorReportStore({ initialReport: initial, run: async () => initial })
    const pairing = store.prepareReviewSession()
    expect(pairing.code).toMatch(/^vdp1:[A-Za-z0-9_-]{24}$/)
    const binding = store.bindReviewSession({ code: pairing.code, agent: 'codex' })
    expect(binding.token).toMatch(/^vdt1:[A-Za-z0-9_-]{43}$/)
    expect(() => store.bindReviewSession({ code: pairing.code, agent: 'codex' }))
      .toThrowError(expect.objectContaining({ code: 'review-unauthorized' }))

    const waiting = store.waitForReviewTask({ token: binding.token, timeoutMs: 1_000 })
    expect(store.getReviewState()).toMatchObject({ session: { agent: 'codex', waiting: true }, tasks: [] })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const submitted = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    const claimed = await waiting

    expect(claimed).toMatchObject({ id: submitted.id, status: 'running', findings: [{ id: finding.id }] })
    expect(store.getReviewState()).toMatchObject({ session: { agent: 'codex', waiting: false } })
    expect(store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' }).id).toBe(submitted.id)
    await expect(store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })).resolves.toMatchObject({ id: submitted.id, status: 'running' })
    expect(() => store.cancelReview({ id: submitted.id })).toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    expect(store.cancelReview({ id: submitted.id, abandon: true })).toMatchObject({
      status: 'cancelled',
      result: expect.stringContaining('Agent may still be working')
    })
  })

  test('keeps queued tasks bound to their original session across an explicit rebind', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const store = new InspectorReportStore({ initialReport: initial, run: async () => initial })
    const firstCode = store.prepareReviewSession()
    const first = store.bindReviewSession({ code: firstCode.code, agent: 'codex' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: first.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    const secondCode = store.prepareReviewSession()
    const second = store.bindReviewSession({ code: secondCode.code, agent: 'opencode' })

    await expect(store.waitForReviewTask({ token: second.token, timeoutMs: 0 })).resolves.toBeUndefined()
    await expect(store.waitForReviewTask({ token: first.token, timeoutMs: 0 })).resolves.toMatchObject({ id: task.id, status: 'running' })
    expect(store.getReviewState().session).toEqual({ id: second.id, agent: 'opencode', waiting: false })
    expect(() => store.submitReview({ bindingId: first.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' }))
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    const completed = await store.completeReviewTask({ token: first.token, id: task.id })
    await expect(store.completeReviewTask({ token: first.token, id: task.id })).resolves.toEqual(completed)
    expect(() => store.waitForReviewTask({ token: first.token, timeoutMs: 25_000 }))
      .toThrowError(expect.objectContaining({ code: 'review-unauthorized' }))
  })

  test('replacing an idle binding wakes its waiter and retires the old token', async () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace') })
    const previous = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'omp' })
    const waiting = store.waitForReviewTask({ token: previous.token, timeoutMs: 30_000 })
    const current = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    await expect(waiting).resolves.toBeUndefined()
    expect(() => store.waitForReviewTask({ token: previous.token, timeoutMs: 0 }))
      .toThrowError(expect.objectContaining({ code: 'review-unauthorized' }))
    expect(store.getReviewState().session).toEqual({ id: current.id, agent: 'codex', waiting: false })
    store.close()
  })

  test('coordinates replacement pairing across tabs and requires the current code to rotate or cancel', () => {
    let now = new Date('2026-12-03T00:00:00.000Z')
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const store = new InspectorReportStore({ initialReport: initial, now: () => now })
    const first = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const pending = store.prepareReviewSession()

    expect(store.getReviewState()).toMatchObject({ pairingPending: true, session: { id: first.id } })
    expect(() => store.prepareReviewSession())
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    expect(() => store.prepareReviewSession({ code: 'vdp1:0123456789abcdefghijklmn' }))
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    expect(() => store.submitReview({ bindingId: first.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' }))
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))

    const rotated = store.prepareReviewSession({ code: pending.code })
    expect(rotated.code).not.toBe(pending.code)
    expect(() => store.cancelReviewPairing({ code: pending.code }))
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    store.cancelReviewPairing({ code: rotated.code })
    expect(store.getReviewState().pairingPending).toBe(false)
    expect(() => store.submitReview({ bindingId: first.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })).not.toThrow()

    const expiring = store.prepareReviewSession()
    now = new Date('2026-12-03T00:06:00.000Z')
    expect(store.getReviewState().pairingPending).toBe(false)
    expect(() => store.cancelReviewPairing({ code: expiring.code }))
      .toThrowError(expect.objectContaining({ code: 'review-conflict' }))
    store.close()
  })

  test('refuses stale queued work and verifies fixes conservatively', async () => {
    const file = '/workspace/App.vue'
    let next = verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 9 }] })])
    const store = new InspectorReportStore({
      initialReport: verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 3 }] })]),
      run: async () => next
    })
    const pairing = store.prepareReviewSession()
    const binding = store.bindReviewSession({ code: pairing.code, agent: 'omp' })
    let snapshot = store.getSnapshot()
    let finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const staleTask = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.run({ snapshotId: snapshot.snapshotId })
    await expect(store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })).resolves.toBeUndefined()
    expect(store.getReviewState().tasks.find(task => task.id === staleTask.id)).toMatchObject({ status: 'needs-review', result: expect.stringContaining('snapshot changed') })

    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    let submitted = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    await expect(store.completeReviewTask({ token: binding.token, id: submitted.id, result: 'Moved code while editing.' }))
      .resolves.toMatchObject({ status: 'needs-review', result: expect.stringContaining('rule and file pair remains') })
    expect(store.cancelReview({ id: submitted.id })).toMatchObject({ status: 'cancelled' })

    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    submitted = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    next = verifiableReport('/workspace', [], 'partial')
    await expect(store.completeReviewTask({ token: binding.token, id: submitted.id }))
      .resolves.toMatchObject({ status: 'needs-review', result: expect.stringContaining('coverage is partial') })

    const incompleteSnapshot = store.getSnapshot()
    next = verifiableReport('/workspace', [diagnostic({ file })])
    await store.run({ snapshotId: incompleteSnapshot.snapshotId })
    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    submitted = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    next = verifiableReport('/workspace', [])
    await expect(store.completeReviewTask({ token: binding.token, id: submitted.id }))
      .resolves.toMatchObject({ status: 'fixed', result: expect.stringContaining('executed the selected rules') })
  })

  test('records non-problem review without suppressing the diagnostic', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    let runs = 0
    const store = new InspectorReportStore({ initialReport: initial, run: async () => { runs++; return initial } })
    const pairing = store.prepareReviewSession()
    const binding = store.bindReviewSession({ code: pairing.code, agent: 'qoder' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'not-a-problem' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    const completed = await store.completeReviewTask({ token: binding.token, id: task.id, result: 'Confirmed by the owning team.' })

    expect(completed).toMatchObject({ status: 'reviewed', result: expect.stringContaining('CI gates remain unchanged') })
    expect(runs).toBe(0)
    expect(store.getSnapshot().counts.findings).toBe(1)
    const request = { bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'not-a-problem' } as const
    expect(store.submitReview({ ...request, findingIds: [...request.findingIds] }).id).toBe(task.id)
    expect(store.cancelReview({ id: task.id })).toMatchObject({ status: 'cancelled' })
    const resubmitted = store.submitReview({ ...request, findingIds: [...request.findingIds] })
    expect(resubmitted).toMatchObject({ status: 'queued' })
    expect(resubmitted.id).not.toBe(task.id)
  })

  test('keeps captured task evidence readable across an unrelated rescan', async () => {
    const file = '/workspace/App.vue'
    const evidence = Array.from({ length: 25 }, (_, index) => ({ kind: 'source', file, line: index + 1, message: `Evidence ${index}` }))
    const initial = verifiableReport('/workspace', [diagnostic({ file, evidence })])
    const store = new InspectorReportStore({ initialReport: initial, run: async () => initial })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'claude-code' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    await store.run({ snapshotId: snapshot.snapshotId })

    const captured = store.getReviewFinding({ token: binding.token, taskId: task.id, findingId: finding.id, evidenceOffset: 20, evidenceLimit: 20 })
    expect(captured).toMatchObject({ snapshotId: snapshot.snapshotId, evidenceOffset: 20, evidenceTotal: 25 })
    expect(captured.evidence.map(item => item.message)).toEqual(['Evidence 20', 'Evidence 21', 'Evidence 22', 'Evidence 23', 'Evidence 24'])
    await store.completeReviewTask({ token: binding.token, id: task.id })
    expect(() => store.getReviewFinding({ token: binding.token, taskId: task.id, findingId: finding.id }))
      .toThrowError(expect.objectContaining({ code: 'review-unavailable' }))
  })

  test('does not call an applied suppression a source fix', async () => {
    const file = '/workspace/App.vue'
    const original = diagnostic({ file, evidence: [{ kind: 'source', file, line: 3 }] })
    const initial = verifiableReport('/workspace', [original])
    const suppressed = verifiableReport('/workspace', [])
    suppressed.suppressionAudit = [{
      status: 'applied',
      ruleCode: original.code,
      reason: 'Accepted exception',
      directive: {
        text: 'vue-doctor-disable-next-line fixture/rule -- Accepted exception',
        location: { file, precision: 'line', start: { line: 1 } },
        mode: 'next-line'
      },
      diagnostics: [original]
    }]
    const store = new InspectorReportStore({ initialReport: initial, run: async () => suppressed })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })

    await expect(store.completeReviewTask({ token: binding.token, id: task.id }))
      .resolves.toMatchObject({ status: 'needs-review', result: expect.stringContaining('suppressed') })
  })

  test('does not call a finding shifted by its new suppression directive fixed', async () => {
    const file = '/workspace/App.vue'
    const selected = diagnostic({ file, evidence: [{ kind: 'source', file, line: 3 }] })
    const shifted = diagnostic({ file, evidence: [{ kind: 'source', file, line: 4 }] })
    const after = verifiableReport('/workspace', [])
    after.suppressionAudit = [{
      status: 'applied', ruleCode: shifted.code, reason: 'Accepted occurrence',
      directive: { text: 'vue-doctor-disable-next-line fixture/rule -- Accepted occurrence', mode: 'next-line', location: { file, precision: 'line', start: { line: 3 } } },
      diagnostics: [shifted]
    }]
    const store = new InspectorReportStore({ initialReport: verifiableReport('/workspace', [selected]), run: async () => after })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })

    await expect(store.completeReviewTask({ token: binding.token, id: task.id }))
      .resolves.toMatchObject({ status: 'needs-review', result: expect.stringContaining('suppressed') })
  })

  test('remaps reviewed non-problems after line movement and flags semantic ambiguity', async () => {
    const file = '/workspace/App.vue'
    let next = verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 9, message: 'same evidence' }] })])
    const store = new InspectorReportStore({
      initialReport: verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 3, message: 'same evidence' }] })]),
      run: async () => next
    })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    let snapshot = store.getSnapshot()
    let finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    let task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'not-a-problem' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    await store.completeReviewTask({ token: binding.token, id: task.id })
    await store.run({ snapshotId: snapshot.snapshotId })

    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    expect(store.getReviewState()).toMatchObject({ reviewedFindingIds: [finding.id] })

    next = verifiableReport('/workspace', [])
    await store.run({ snapshotId: snapshot.snapshotId })
    snapshot = store.getSnapshot()
    next = verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 20, message: 'same evidence' }] })])
    await store.run({ snapshotId: snapshot.snapshotId })
    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    expect(store.getReviewState().reviewedFindingIds).not.toContain(finding.id)

    const ambiguousInitial = [
      diagnostic({ file, evidence: [{ kind: 'source', file, line: 12, message: 'duplicate evidence' }] }),
      diagnostic({ file, evidence: [{ kind: 'source', file, line: 14, message: 'duplicate evidence' }] })
    ]
    next = verifiableReport('/workspace', ambiguousInitial)
    await store.run({ snapshotId: snapshot.snapshotId })
    snapshot = store.getSnapshot()
    finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'not-a-problem' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    await store.completeReviewTask({ token: binding.token, id: task.id })
    next = verifiableReport('/workspace', [
      diagnostic({ file, evidence: [{ kind: 'source', file, line: 16, message: 'duplicate evidence' }] }),
      diagnostic({ file, evidence: [{ kind: 'source', file, line: 18, message: 'duplicate evidence' }] })
    ])
    await store.run({ snapshotId: snapshot.snapshotId })
    expect(store.getReviewState().tasks.find(item => item.id === task.id)).toMatchObject({ reviewAmbiguous: true })
    expect(store.getReviewState().reviewedFindingIds).not.toEqual(expect.arrayContaining(
      store.queryFindings({ snapshotId: store.getSnapshot().snapshotId }).items.map(item => item.id)
    ))
  })

  test('maps a non-problem completed after an unrelated rescan to the current finding', async () => {
    const file = '/workspace/App.vue'
    const moved = verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 9, message: 'same evidence' }] })])
    const store = new InspectorReportStore({
      initialReport: verifiableReport('/workspace', [diagnostic({ file, evidence: [{ kind: 'source', file, line: 3, message: 'same evidence' }] })]),
      run: async () => moved
    })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const initial = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: initial.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: initial.snapshotId, findingIds: [finding.id], action: 'not-a-problem' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    await store.run({ snapshotId: initial.snapshotId })
    await store.completeReviewTask({ token: binding.token, id: task.id })

    const current = store.getSnapshot()
    const movedFinding = store.queryFindings({ snapshotId: current.snapshotId }).items[0]!
    expect(store.getReviewState().reviewedFindingIds).toEqual([movedFinding.id])
  })

  test('keeps active reviews when the bounded completed history rolls over', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const store = new InspectorReportStore({ initialReport: initial })
    const first = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const { snapshotId } = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId }).items[0]!
    const active = store.submitReview({ bindingId: first.id, snapshotId, findingIds: [finding.id], action: 'fix' })
    const { id: bindingId, token } = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'opencode' })

    for (let index = 0; index < 52; index++) {
      const task = store.submitReview({ bindingId, snapshotId, findingIds: [finding.id], action: 'not-a-problem', note: `Review ${index}` })
      await store.waitForReviewTask({ token, timeoutMs: 0 })
      await store.completeReviewTask({ token, id: task.id })
    }

    const { tasks } = store.getReviewState()
    expect(tasks).toHaveLength(51)
    expect(tasks[0]).toMatchObject({ id: active.id, status: 'queued' })
    expect(tasks[1]).toMatchObject({ status: 'reviewed', findingCount: 1 })
    expect(tasks.at(-1)).toMatchObject({ status: 'reviewed', findingCount: 1 })
    expect(Buffer.byteLength(JSON.stringify(store.getReviewState()))).toBeLessThan(128 * 1024)
    store.cancelReview({ id: active.id })
    const history = store.getReviewState().tasks
    expect(history).toHaveLength(50)
    expect(history.at(-1)).toMatchObject({ id: active.id, status: 'cancelled' })
    expect(history.some(task => task.id === tasks[1]!.id)).toBe(false)
  })

  test('keeps browser review state compact for maximum finding batches', async () => {
    const diagnostics = Array.from({ length: 100 }, (_, index) => diagnostic({
      id: `vd1:${String(index).padStart(32, '0')}`,
      file: `/workspace/File-${index}.vue`,
      message: `Large finding ${index} ${'x'.repeat(2_000)}`
    }))
    const store = new InspectorReportStore({ initialReport: verifiableReport('/workspace', diagnostics) })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const { snapshotId } = store.getSnapshot()
    const findingIds = store.queryFindings({ snapshotId, limit: 100 }).items.map(item => item.id)

    for (let index = 0; index < 50; index++) {
      const task = store.submitReview({
        bindingId: binding.id,
        snapshotId,
        findingIds,
        action: 'not-a-problem',
        note: `Review ${index}`
      })
      await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
      await store.completeReviewTask({ token: binding.token, id: task.id, result: 'Reviewed.' })
    }

    const state = store.getReviewState()
    expect(state.tasks).toHaveLength(50)
    expect(state.tasks.every(task => task.findingCount === 100 && !('findings' in task) && !('note' in task))).toBe(true)
    expect(state.reviewedFindingIds).toHaveLength(100)
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(128 * 1024)
    expect(JSON.stringify(state)).not.toContain('Large finding')
  })

  test('bounds active review tasks before retaining more task evidence', () => {
    let next = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue', message: 'next generation' })])
    const store = new InspectorReportStore({
      initialReport: verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })]),
      run: async () => next
    })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const { snapshotId } = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId }).items[0]!
    for (let index = 0; index < 20; index++) {
      store.submitReview({ bindingId: binding.id, snapshotId, findingIds: [finding.id], action: 'fix', note: `Task ${index}` })
    }
    expect(() => store.submitReview({ bindingId: binding.id, snapshotId, findingIds: [finding.id], action: 'fix', note: 'Task 20' }))
      .toThrowError(expect.objectContaining({ code: 'review-unavailable' }))
    return store.run({ snapshotId }).then(() => {
      const current = store.getSnapshot()
      const currentFinding = store.queryFindings({ snapshotId: current.snapshotId }).items[0]!
      expect(store.getReviewState().tasks.filter(task => task.status === 'needs-review')).toHaveLength(20)
      expect(() => store.submitReview({
        bindingId: binding.id,
        snapshotId: current.snapshotId,
        findingIds: [currentFinding.id],
        action: 'fix'
      })).not.toThrow()
    })
  })

  test('shares retained finding evidence across tasks and releases it after the final task', () => {
    const store = new InspectorReportStore({ initialReport: verifiableReport('/workspace', [diagnostic({
      file: '/workspace/App.vue',
      evidence: Array.from({ length: 25 }, (_, index) => ({ kind: 'source', file: '/workspace/App.vue', line: index + 1 }))
    })]) })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'codex' })
    const { snapshotId } = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId }).items[0]!
    const first = store.submitReview({ bindingId: binding.id, snapshotId, findingIds: [finding.id], action: 'fix', note: 'First' })
    const second = store.submitReview({ bindingId: binding.id, snapshotId, findingIds: [finding.id], action: 'fix', note: 'Second' })
    const queue = (store as unknown as { reviewQueue: { capturedDetails: Map<string, { references: number }> } }).reviewQueue

    expect([...queue.capturedDetails.values()].map(item => item.references)).toEqual([2])
    store.cancelReview({ id: first.id })
    expect([...queue.capturedDetails.values()].map(item => item.references)).toEqual([1])
    store.cancelReview({ id: second.id })
    expect(queue.capturedDetails.size).toBe(0)
  })

  test.each([false, true])('verifies with a fresh scan after an earlier scan settles (failed: %s)', async failed => {
    const file = '/workspace/App.vue'
    let calls = 0
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const initial = verifiableReport('/workspace', [diagnostic({ file })])
    const resolved = verifiableReport('/workspace', [])
    const store = new InspectorReportStore({
      initialReport: initial,
      run: async () => {
        calls++
        if (calls === 1) {
          await blocked
          if (failed) throw new Error('earlier scan failed')
        }
        return calls === 1 ? initial : resolved
      }
    })
    const pairing = store.prepareReviewSession()
    const binding = store.bindReviewSession({ code: pairing.code, agent: 'opencode' })
    const snapshot = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId: snapshot.snapshotId }).items[0]!
    const task = store.submitReview({ bindingId: binding.id, snapshotId: snapshot.snapshotId, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })
    const unrelatedScan = store.run({ snapshotId: snapshot.snapshotId })
    const completion = store.completeReviewTask({ token: binding.token, id: task.id })
    release()

    if (failed) await expect(unrelatedScan).rejects.toThrow('earlier scan failed')
    else await unrelatedScan
    await expect(completion).resolves.toMatchObject({ status: 'fixed' })
    expect(calls).toBe(2)
  })

  test('can retry an unresolved batch on the same snapshot without dismissing its history', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const after = verifiableReport('/workspace', [])
    after.run!.target.files.push('Other.vue')
    let ready = false
    const store = new InspectorReportStore({ initialReport: initial, run: async () => {
      if (!ready) throw new Error('Scan unavailable')
      return after
    } })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'omp' })
    const { snapshotId } = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId }).items[0]!
    const request = { snapshotId, bindingId: binding.id, findingIds: [finding.id], action: 'fix' as const }
    const batch = store.submitReview(request)
    await store.waitForReviewTask({ token: binding.token })
    await expect(store.completeReviewTask({ id: batch.id, token: binding.token })).resolves.toMatchObject({ status: 'needs-review' })
    ready = true
    const retry = store.submitReview(request)
    expect(retry.id).not.toBe(batch.id)
    await expect(store.waitForReviewTask({ token: binding.token, timeoutMs: 0 })).resolves.toMatchObject({ id: retry.id })
    // One of two files was checked. The aggregate does not identify which one.
    await expect(store.completeReviewTask({ id: retry.id, token: binding.token })).resolves.toMatchObject({ status: 'needs-review' })
    store.close()
  })

  test('closing the Inspector stops a pending fix verification', async () => {
    const initial = verifiableReport('/workspace', [diagnostic({ file: '/workspace/App.vue' })])
    const store = new InspectorReportStore({ initialReport: initial, run: async () => initial })
    const binding = store.bindReviewSession({ code: store.prepareReviewSession().code, agent: 'omp' })
    const { snapshotId } = store.getSnapshot()
    const finding = store.queryFindings({ snapshotId }).items[0]!
    const task = store.submitReview({ snapshotId, bindingId: binding.id, findingIds: [finding.id], action: 'fix' })
    await store.waitForReviewTask({ token: binding.token })
    const verification = store.completeReviewTask({ token: binding.token, id: task.id })
    store.close()
    await expect(verification).rejects.toMatchObject({ code: 'closed' })
  })

  test('close is idempotent and rejects later reads and runs', async () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace'), run: async () => report('/workspace') })
    const pairing = store.prepareReviewSession()
    const binding = store.bindReviewSession({ code: pairing.code, agent: 'codex' })
    const waiting = store.waitForReviewTask({ token: binding.token, timeoutMs: 30_000 })
    store.close()
    store.close()

    await expect(waiting).resolves.toBeUndefined()
    expect(() => store.getSnapshot()).toThrowError(expect.objectContaining({ code: 'closed' }))
    await expect(store.run()).rejects.toMatchObject({ code: 'closed' })
  })

  test('rejects unknown protocol fields before executing a query', () => {
    const store = new InspectorReportStore({ initialReport: report('/workspace') })
    const snapshotId = store.getSnapshot().snapshotId
    expect(() => store.queryFindings({ snapshotId, unexpected: true } as never))
      .toThrowError(new InspectorProtocolError('invalid-request', 'Unknown request field: unexpected.'))
  })
})

function diagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
  return {
    code: 'fixture/rule',
    severity: 'warning',
    message: 'Fixture finding',
    evidence: [],
    fixes: [],
    confidence: 'high',
    ...overrides
  }
}

function report(root: string, diagnostics: Diagnostic[] = []): DoctorReport {
  return {
    project: { root, vueFramework: 'vue3', uiLibraries: [] },
    inventory: { root, packages: {} },
    coverage: {
      status: 'complete',
      source: { status: 'complete', scannedFileCount: 0, failedFiles: [] },
      componentLibraries: []
    },
    diagnostics
  }
}

function verifiableReport(
  root: string,
  diagnostics: Diagnostic[],
  coverageStatus: DoctorReport['coverage']['status'] = 'complete'
): DoctorReport {
  const input = report(root, diagnostics)
  input.coverage.status = coverageStatus
  input.coverage.source.status = coverageStatus
  input.run = {
    status: coverageStatus,
    target: { mode: 'files', scopes: [], requestedFiles: ['App.vue'], files: ['App.vue'] }
  }
  input.checks = [{ ruleCode: 'fixture/rule', status: 'checked', files: 1 }]
  return input
}

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  temporaryRoots.push(root)
  return root
}
