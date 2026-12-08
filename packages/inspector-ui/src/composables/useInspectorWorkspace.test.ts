import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, test, vi } from 'vitest'
import type { InspectorSharedState, InspectorSnapshot } from '@daguanren21/vue-doctor-inspector-protocol'
import type { InspectorTransport } from '../transport'
import type { InspectorConnectionEvent } from '../transport'
import { useInspectorWorkspace } from './useInspectorWorkspace'

const firstId = `vds1:${'1'.repeat(32)}`
const secondId = `vds1:${'2'.repeat(32)}`
const bindingId = `vdb1:${'a'.repeat(24)}`

function snapshot(snapshotId: string, revision: number, coverageStatus: InspectorSnapshot['coverageStatus'] = 'complete'): InspectorSnapshot {
  return {
    snapshotId,
    revision,
    createdAt: '2026-10-06T00:00:00.000Z',
    project: { name: 'fixture', vueFramework: 'vue3' },
    coverageStatus,
    counts: { findings: 1, suppressed: 0, errors: 0, warnings: 1, info: 0 },
    facets: { severities: [{ value: 'warning', count: 1 }], domains: [], rules: [], packages: [], sources: [] },
    facetLimit: 200,
    facetTruncated: { severities: false, domains: false, rules: false, packages: false, sources: false },
    run: { status: 'idle' }
  }
}

function transportFixture(options: { snapshots?: InspectorSnapshot[] } = {}) {
  let listener: ((state: Readonly<InspectorSharedState>) => void) | undefined
  let connectionListener: ((event: InspectorConnectionEvent) => void) | undefined
  const snapshots = [...(options.snapshots ?? [snapshot(firstId, 1)])]
  const transport: InspectorTransport = {
    getSnapshot: vi.fn(async () => snapshots.shift() ?? snapshot(firstId, 1)),
    queryFindings: vi.fn(async request => ({
      snapshotId: request.snapshotId,
      offset: request.offset ?? 0,
      limit: request.limit ?? 100,
      total: 1,
      items: [{ id: `finding:${request.snapshotId}`, ruleCode: 'fixture-rule', severity: 'warning' as const, confidence: 'high' as const, message: request.snapshotId, source: 'fixture', hasSuggestions: false }]
    })),
    getFinding: vi.fn(async request => ({ id: request.id, snapshotId: request.snapshotId, ruleCode: 'fixture-rule', severity: 'warning' as const, confidence: 'high' as const, message: 'fixture', source: 'fixture', hasSuggestions: false, evidenceOffset: request.evidenceOffset ?? 0, evidenceLimit: request.evidenceLimit ?? 20, evidenceTotal: 45, evidence: [{ kind: `page-${request.evidenceOffset ?? 0}` }], suggestions: [], tags: [], edits: [] })),
    getCoverage: vi.fn(async request => ({ snapshotId: request.snapshotId, offset: 0, limit: 100, total: 0, items: [], summary: [] })),
    queryRules: vi.fn(async request => ({ snapshotId: request.snapshotId, offset: 0, limit: 100, total: 0, items: [] })),
    queryAudit: vi.fn(async request => ({ snapshotId: request.snapshotId, offset: 0, limit: 100, total: 0, items: [] })),
    getAudit: vi.fn(async request => ({
      id: request.id,
      ruleCode: 'fixture-rule',
      status: 'applied' as const,
      reason: 'Reviewed locally',
      diagnosticTotal: 45,
      diagnosticOffset: request.diagnosticOffset ?? 0,
      diagnosticLimit: request.diagnosticLimit ?? 20,
      directive: { file: 'App.vue', line: 1, text: 'vue-doctor-disable-next-line fixture-rule' },
      diagnostics: [{ id: `diagnostic-${request.diagnosticOffset ?? 0}`, severity: 'warning' as const, message: 'fixture' }]
    })),
    run: vi.fn(async () => ({ accepted: false, revision: 2, snapshotId: firstId })),
    getSnippet: vi.fn(async request => ({ snapshotId: request.snapshotId, findingId: request.id, file: 'App.vue', startLine: 1, endLine: 1, language: 'vue', content: '' })),
    openEditor: vi.fn(async request => ({ snapshotId: request.snapshotId, ok: true as const })),
    exportReport: vi.fn(async request => ({ snapshotId: request.snapshotId, format: 'json' as const, contentType: 'application/json; charset=utf-8' as const, content: '{}' })),
    getReviewState: vi.fn(async () => ({ revision: 1, session: { id: bindingId, agent: 'codex' as const, waiting: false }, tasks: [], reviewedFindingIds: [], pairingPending: false })),
    prepareReviewSession: vi.fn(async () => ({ code: 'ABC-123', expiresAt: '2026-10-06T00:05:00.000Z', revision: 2 })),
    cancelReviewPairing: vi.fn(async () => undefined),
    submitReview: vi.fn(async request => ({
      id: 'review-1', snapshotId: request.snapshotId, action: request.action, status: 'queued' as const,
      findingCount: request.findingIds.length, createdAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z'
    })),
    cancelReview: vi.fn(async request => ({
      id: request.id, snapshotId: firstId, action: 'fix' as const, status: 'cancelled' as const,
      findingCount: 1, createdAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z'
    })),
    subscribeConnection: vi.fn(next => {
      connectionListener = next
      next({ status: 'connected' })
      return () => { connectionListener = undefined }
    }),
    subscribe: vi.fn(async next => { listener = next; next({ namespace: 'vue-doctor', protocolVersion: 1, revision: 1, reviewRevision: 0, snapshotId: firstId, status: 'idle' }); return () => { listener = undefined } }),
    close: vi.fn()
  }
  return {
    transport,
    emit: (state: InspectorSharedState) => listener?.(state),
    emitConnection: (event: InspectorConnectionEvent) => connectionListener?.(event)
  }
}

describe('useInspectorWorkspace', () => {
  test('an invalid initial snapshot leaves the workspace reconnectable without subscribing', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.getSnapshot).mockResolvedValueOnce(undefined as never)
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    expect(state.connectionStatus.value).toBe('error')
    expect(state.connectionError.value).toContain('missing snapshotId')
    expect(fixture.transport.subscribe).not.toHaveBeenCalled()
    expect(fixture.transport.close).toHaveBeenCalledOnce()
    scope.stop()
  })

  test('late page replies cannot replace a newer snapshot', async () => {
    const fixture = transportFixture({ snapshots: [snapshot(firstId, 1), snapshot(secondId, 2)] })
    let resolveOld!: (value: Awaited<ReturnType<InspectorTransport['queryFindings']>>) => void
    const query = vi.mocked(fixture.transport.queryFindings)
    query.mockResolvedValueOnce({ snapshotId: firstId, offset: 0, limit: 100, total: 1, items: [] })
      .mockImplementationOnce(request => new Promise(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce({ snapshotId: secondId, offset: 0, limit: 100, total: 1, items: [{ id: 'new', ruleCode: 'new', severity: 'warning', confidence: 'high', message: 'new', source: 'fixture', hasSuggestions: false }] })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport, debounceMs: 0 }))!
    await state.initialize()
    state.findingFilters.query = 'old request'
    await new Promise(resolve => setTimeout(resolve, 0))
    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 2, snapshotId: secondId, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 0))
    resolveOld({ snapshotId: firstId, offset: 0, limit: 100, total: 1, items: [{ id: 'old', ruleCode: 'old', severity: 'warning', confidence: 'high', message: 'old', source: 'fixture', hasSuggestions: false }] })
    await nextTick()
    expect(state.snapshot.value?.snapshotId).toBe(secondId)
    expect(state.findings.value.items[0]?.id).toBe('new')
    scope.stop()
  })

  test('accepted false joins an existing run and keeps shared state authoritative', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.run).mockImplementationOnce(async () => {
      fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 2, snapshotId: firstId, status: 'running' })
      return { accepted: false, revision: 2, snapshotId: firstId }
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.runAgain()
    expect(state.runError.value).toBeUndefined()
    expect(state.running.value).toBe(true)
    expect(state.snapshot.value?.snapshotId).toBe(firstId)
    scope.stop()
  })

  test('a later idle shared state clears the prior run error', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 1, snapshotId: firstId, status: 'error', error: 'failed' })
    expect(state.runError.value).toBe('failed')
    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 1, snapshotId: firstId, status: 'idle' })
    expect(state.runError.value).toBeUndefined()
    scope.stop()
  })

  test('a disconnect keeps the last snapshot visible and marks it stale', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    const visibleSnapshot = state.snapshot.value
    fixture.emitConnection({ status: 'disconnected', error: new Error('socket closed') })
    expect(state.connectionStatus.value).toBe('error')
    expect(state.connectionError.value).toBe('socket closed')
    expect(state.snapshot.value).toBe(visibleSnapshot)
    expect(state.stale.value).toBe(true)
    scope.stop()
  })

  test('paging replaces a selection that is absent from the new result page', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.loadReviewState()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(state.selectedFindingId.value).toBe(`finding:${firstId}`)
    vi.mocked(fixture.transport.queryFindings).mockResolvedValueOnce({
      snapshotId: firstId,
      offset: 100,
      limit: 100,
      total: 101,
      items: [{ id: 'finding:page-2', ruleCode: 'fixture-rule', severity: 'warning', confidence: 'high', message: 'page 2', source: 'fixture', hasSuggestions: false }]
    })
    state.setFindingPage(100)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(state.selectedFindingId.value).toBe('finding:page-2')
    expect(state.evidenceOffset.value).toBe(0)
    expect(fixture.transport.getFinding).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'finding:page-2' }))
    scope.stop()
  })

  test('a failed selection from a previous result leaves an empty page unselected', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    const previousId = state.selectedFindingId.value!
    vi.mocked(fixture.transport.queryFindings).mockResolvedValueOnce({ snapshotId: firstId, offset: 0, limit: 100, total: 0, items: [] })
    await state.loadActiveView()
    vi.mocked(fixture.transport.getFinding).mockRejectedValueOnce(new Error('Finding no longer available'))
    state.selectFinding(previousId)
    await vi.waitFor(() => expect(state.detailLoading.value).toBe(false))
    expect(state.selectedFindingId.value).toBeUndefined()
    expect(state.selectedFinding.value).toBeUndefined()
    await state.loadActiveView()
    await vi.waitFor(() => expect(state.selectedFinding.value?.id).toBe(previousId))
    scope.stop()
  })

  test('zero findings is only clean when coverage is complete', async () => {
    const blocked = snapshot(firstId, 1, 'blocked')
    blocked.counts.findings = 0
    const fixture = transportFixture({ snapshots: [blocked] })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    expect(state.zeroFindingsIsClean.value).toBe(false)
    scope.stop()
  })

  test('finding evidence is requested and rendered one bounded page at a time', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.transport.getFinding).toHaveBeenLastCalledWith(expect.objectContaining({ evidenceOffset: 0, evidenceLimit: 20 }))
    state.setEvidencePage(20)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.transport.getFinding).toHaveBeenLastCalledWith(expect.objectContaining({ evidenceOffset: 20, evidenceLimit: 20 }))
    expect(state.selectedFinding.value?.evidenceOffset).toBe(20)
    expect(state.selectedFinding.value?.evidence).toEqual([{ kind: 'page-20' }])
    scope.stop()
  })

  test('audit diagnostics are requested one bounded page at a time', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.queryAudit).mockImplementation(async request => ({
      snapshotId: request.snapshotId,
      offset: 0,
      limit: 100,
      total: 1,
      items: [{
        id: 'audit-1',
        ruleCode: 'fixture-rule',
        status: 'applied',
        diagnosticTotal: 45,
        diagnosticOffset: 0,
        diagnosticLimit: 20,
        directive: { file: 'App.vue', line: 1, text: 'vue-doctor-disable-next-line fixture-rule' },
        diagnostics: [{ id: 'diagnostic-0', severity: 'warning', message: 'fixture' }]
      }]
    }))
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('audit'), connect: async () => fixture.transport }))!
    await state.initialize()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.transport.getAudit).toHaveBeenLastCalledWith(expect.objectContaining({ diagnosticOffset: 0, diagnosticLimit: 20 }))
    state.setAuditDiagnosticPage(20)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.transport.getAudit).toHaveBeenLastCalledWith(expect.objectContaining({ diagnosticOffset: 20, diagnosticLimit: 20 }))
    expect(state.selectedAudit.value?.diagnosticOffset).toBe(20)
    expect(state.selectedAudit.value?.diagnostics[0]?.id).toBe('diagnostic-20')
    scope.stop()
  })

  test('a superseded or disposed connection is closed before it can publish state', async () => {
    const oldFixture = transportFixture()
    const currentFixture = transportFixture({ snapshots: [snapshot(secondId, 2)] })
    let resolveOld!: (transport: InspectorTransport) => void
    const connect = vi.fn()
      .mockImplementationOnce(() => new Promise<InspectorTransport>(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(currentFixture.transport)
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect }))!
    const oldAttempt = state.initialize()
    await state.initialize()
    resolveOld(oldFixture.transport)
    await oldAttempt
    expect(oldFixture.transport.close).toHaveBeenCalledOnce()
    expect(state.snapshot.value?.snapshotId).toBe(secondId)

    const disposedFixture = transportFixture()
    let resolveDisposed!: (transport: InspectorTransport) => void
    const disposedScope = effectScope()
    const disposedState = disposedScope.run(() => useInspectorWorkspace({
      route: ref('findings'),
      connect: () => new Promise<InspectorTransport>(resolve => { resolveDisposed = resolve })
    }))!
    const disposedAttempt = disposedState.initialize()
    disposedScope.stop()
    resolveDisposed(disposedFixture.transport)
    await disposedAttempt
    expect(disposedFixture.transport.close).toHaveBeenCalledOnce()
    scope.stop()
  })

  test('review selection survives filtering within a snapshot and clears when the snapshot changes', async () => {
    const fixture = transportFixture({ snapshots: [snapshot(firstId, 1), snapshot(secondId, 2)] })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport, debounceMs: 0 }))!
    await state.initialize()
    await new Promise(resolve => setTimeout(resolve, 0))
    const findingId = `finding:${firstId}`
    state.toggleFindingReview(findingId, true)
    state.findingFilters.domain = 'vue'
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(state.selectedFindingIds.value.has(findingId)).toBe(true)

    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 2, snapshotId: secondId, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(state.selectedFindingIds.value.size).toBe(0)
    expect(state.findingFilters.domain).toBe('vue')
    scope.stop()
  })

  test('review state refreshes independently when its shared revision changes', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({
      revision: 3,
      session: { id: bindingId, agent: 'codex', waiting: true },
      tasks: [],
      reviewedFindingIds: [],
      pairingPending: false
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    fixture.emit({
      namespace: 'vue-doctor', protocolVersion: 1, revision: 1, reviewRevision: 3,
      snapshotId: firstId, status: 'idle'
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fixture.transport.getReviewState).toHaveBeenCalledTimes(2)
    expect(state.reviewState.value.session).toEqual({ id: bindingId, agent: 'codex', waiting: true })
    expect(state.reviewAvailable.value).toBe(true)
    scope.stop()
  })

  test('submitting a review uses the current snapshot and clears only after success', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.loadReviewState()
    await new Promise(resolve => setTimeout(resolve, 0))
    const findingId = `finding:${firstId}`
    state.toggleFindingReview(findingId, true)
    await state.submitReview('not-a-problem', 'Reviewed in this project')
    expect(fixture.transport.submitReview).toHaveBeenCalledWith({
      bindingId,
      snapshotId: firstId,
      findingIds: [findingId],
      action: 'not-a-problem',
      note: 'Reviewed in this project'
    })
    expect(state.selectedFindingIds.value.size).toBe(0)
    scope.stop()
  })

  test('caps review selection across pages at the protocol limit', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    for (let index = 0; index < 101; index++) state.toggleFindingReview(`finding-${index}`, true)
    expect(state.selectedFindingIds.value.size).toBe(100)
    expect(state.selectedFindingIds.value.has('finding-100')).toBe(false)
    expect(state.reviewSelectionFull.value).toBe(true)
    scope.stop()
  })

  test('keeps replacement pairing visible until the session identity changes', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.prepareReviewSession).mockResolvedValueOnce({
      code: 'PAIR-2', expiresAt: '2026-10-06T00:05:00.000Z', revision: 2, previousBindingId: bindingId
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await new Promise(resolve => setTimeout(resolve, 0))
    await state.prepareReviewSession()
    vi.mocked(fixture.transport.getReviewState)
      .mockResolvedValueOnce({ revision: 2, session: { id: bindingId, agent: 'codex', waiting: false }, tasks: [], reviewedFindingIds: [], pairingPending: true })
      .mockResolvedValueOnce({ revision: 3, session: { id: `vdb1:${'b'.repeat(24)}`, agent: 'opencode', waiting: true }, tasks: [], reviewedFindingIds: [], pairingPending: false })
    await state.loadReviewState()
    expect(state.reviewPairing.value?.code).toBe('PAIR-2')
    await state.loadReviewState()
    expect(state.reviewPairing.value).toBeUndefined()
    scope.stop()
  })

  test('does not submit to the previous session while replacement pairing is open', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.prepareReviewSession).mockResolvedValueOnce({
      code: 'PAIR-2', expiresAt: '2026-10-06T00:05:00.000Z', revision: 2, previousBindingId: bindingId
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.loadReviewState()
    await state.prepareReviewSession()
    state.toggleFindingReview(`finding:${firstId}`, true)
    await state.submitReview('fix')
    expect(fixture.transport.submitReview).not.toHaveBeenCalled()
    expect(state.selectedFindingIds.value).toEqual(new Set([`finding:${firstId}`]))
    scope.stop()
  })

  test('honors a replacement pairing owned by another Inspector tab', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({
      revision: 2,
      session: { id: bindingId, agent: 'codex', waiting: false },
      tasks: [],
      reviewedFindingIds: [],
      pairingPending: true
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.loadReviewState()
    state.toggleFindingReview(`finding:${firstId}`, true)
    await state.submitReview('fix')
    await state.prepareReviewSession()
    expect(state.reviewState.value.pairingPending).toBe(true)
    expect(state.reviewPairing.value).toBeUndefined()
    expect(fixture.transport.submitReview).not.toHaveBeenCalled()
    expect(fixture.transport.prepareReviewSession).not.toHaveBeenCalled()
    scope.stop()
  })

  test('rotates and cancels only the pairing code owned by this tab', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.prepareReviewSession)
      .mockResolvedValueOnce({ code: 'PAIR-1', expiresAt: '2026-10-06T00:05:00.000Z', revision: 2, previousBindingId: bindingId })
      .mockResolvedValueOnce({ code: 'PAIR-2', expiresAt: '2026-10-06T00:06:00.000Z', revision: 3, previousBindingId: bindingId })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.prepareReviewSession()
    await state.prepareReviewSession()
    expect(fixture.transport.prepareReviewSession).toHaveBeenNthCalledWith(1, undefined)
    expect(fixture.transport.prepareReviewSession).toHaveBeenNthCalledWith(2, { code: 'PAIR-1' })
    expect(state.reviewPairing.value?.code).toBe('PAIR-2')
    await state.cancelReviewPairing()
    expect(fixture.transport.cancelReviewPairing).toHaveBeenCalledWith({ code: 'PAIR-2' })
    expect(state.reviewPairing.value).toBeUndefined()
    scope.stop()
  })

  test('keeps local pairing across older state and clears it after expiry is published', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.prepareReviewSession).mockResolvedValueOnce({
      code: 'PAIR-5', expiresAt: '2026-10-06T00:05:00.000Z', revision: 5, previousBindingId: bindingId
    })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.prepareReviewSession()
    vi.mocked(fixture.transport.getReviewState)
      .mockResolvedValueOnce({ revision: 4, session: { id: bindingId, agent: 'codex', waiting: false }, tasks: [], reviewedFindingIds: [], pairingPending: false })
      .mockResolvedValueOnce({ revision: 5, session: { id: bindingId, agent: 'codex', waiting: false }, tasks: [], reviewedFindingIds: [], pairingPending: false })
    await state.loadReviewState()
    expect(state.reviewPairing.value?.code).toBe('PAIR-5')
    await state.loadReviewState()
    expect(state.reviewPairing.value).toBeUndefined()
    scope.stop()
  })

  test.each(['prepareReviewSession', 'cancelReviewPairing'] as const)('recovers from an expired code after %s without erasing the error', async operation => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.prepareReviewSession()
    vi.mocked(fixture.transport[operation]).mockRejectedValueOnce(new Error('Pairing code expired'))
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({ revision: 3, tasks: [], reviewedFindingIds: [], pairingPending: false })
    await state[operation]()
    expect(state.reviewPairing.value).toBeUndefined()
    expect(state.reviewState.value.pairingPending).toBe(false)
    expect(state.reviewError.value).toBe('Pairing code expired')

    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 1, reviewRevision: 3, snapshotId: firstId, status: 'idle' })
    await nextTick()
    expect(state.reviewError.value).toBe('Pairing code expired')
    vi.mocked(fixture.transport.prepareReviewSession).mockResolvedValueOnce({ code: 'NEW', revision: 4, expiresAt: '2026-10-06T00:10:00.000Z' })
    await state.prepareReviewSession()
    expect(fixture.transport.prepareReviewSession).toHaveBeenLastCalledWith(undefined)
    expect(state.reviewPairing.value?.code).toBe('NEW')
    expect(state.reviewError.value).toBeUndefined()
    scope.stop()
  })

  test('a rejected rotation never exposes another tab’s pending pairing as its own', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.prepareReviewSession)
      .mockResolvedValueOnce({ code: 'OLD', revision: 2, previousBindingId: bindingId, expiresAt: '2026-10-06T00:05:00.000Z' })
      .mockRejectedValueOnce(new Error('Pairing code no longer current'))
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.prepareReviewSession()
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({
      revision: 4, tasks: [], reviewedFindingIds: [], pairingPending: true, session: { id: bindingId, agent: 'codex', waiting: false }
    })
    await state.prepareReviewSession()
    expect(state.reviewState.value.pairingPending).toBe(true)
    expect(state.reviewPairing.value).toBeUndefined()
    await state.cancelReviewPairing()
    await state.prepareReviewSession()
    expect(fixture.transport.cancelReviewPairing).not.toHaveBeenCalled()
    expect(fixture.transport.prepareReviewSession).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  test('reconnecting at the same review revision respects a pending code and can pair after its expiry', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({ revision: 2, tasks: [], reviewedFindingIds: [], pairingPending: true })
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.initialize()
    expect(state.reviewState.value.pairingPending).toBe(true)
    await state.prepareReviewSession()
    expect(fixture.transport.prepareReviewSession).not.toHaveBeenCalled()
    vi.mocked(fixture.transport.getReviewState).mockResolvedValue({ revision: 3, tasks: [], reviewedFindingIds: [], pairingPending: false })
    fixture.emit({ namespace: 'vue-doctor', protocolVersion: 1, revision: 1, reviewRevision: 3, snapshotId: firstId, status: 'idle' })
    await nextTick()
    await state.prepareReviewSession()
    expect(state.reviewPairing.value?.code).toBe('ABC-123')
    scope.stop()
  })

  test('ignores a pending review mutation after reconnecting', async () => {
    const oldFixture = transportFixture()
    const nextFixture = transportFixture({ snapshots: [snapshot(secondId, 2)] })
    let finishOld!: () => void
    vi.mocked(oldFixture.transport.submitReview).mockImplementationOnce(() => new Promise(resolve => {
      finishOld = () => resolve({
        id: 'old-review', snapshotId: firstId, action: 'fix', status: 'queued', findingCount: 1,
        createdAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z'
      })
    }))
    const connect = vi.fn().mockResolvedValueOnce(oldFixture.transport).mockResolvedValueOnce(nextFixture.transport)
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect }))!
    await state.initialize()
    await state.loadReviewState()
    state.toggleFindingReview(`finding:${firstId}`, true)
    const pending = state.submitReview('fix')
    await state.initialize()
    state.toggleFindingReview(`finding:${secondId}`, true)
    finishOld()
    await pending
    expect(state.snapshot.value?.snapshotId).toBe(secondId)
    expect(state.selectedFindingIds.value).toEqual(new Set([`finding:${secondId}`]))
    expect(state.reviewBusy.value).toBe(false)
    scope.stop()
  })

  test('preserves selection and error context when review submission fails', async () => {
    const fixture = transportFixture()
    vi.mocked(fixture.transport.submitReview).mockRejectedValueOnce(new Error('stale review'))
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.loadReviewState()
    const findingId = `finding:${firstId}`
    state.toggleFindingReview(findingId, true)
    await state.submitReview('not-a-problem', 'Keep this reason')
    expect(state.selectedFindingIds.value).toEqual(new Set([findingId]))
    expect(state.reviewError.value).toBe('stale review')
    expect(state.reviewSubmitRevision.value).toBe(0)
    scope.stop()
  })

  test('stops tracking a running task without claiming the Agent was cancelled', async () => {
    const fixture = transportFixture()
    const scope = effectScope()
    const state = scope.run(() => useInspectorWorkspace({ route: ref('findings'), connect: async () => fixture.transport }))!
    await state.initialize()
    await state.cancelReview({
      id: 'running-review', snapshotId: firstId, action: 'fix', status: 'running', findingCount: 1,
      createdAt: '2026-10-06T00:00:00.000Z', updatedAt: '2026-10-06T00:00:00.000Z'
    })
    expect(fixture.transport.cancelReview).toHaveBeenCalledWith({ id: 'running-review', abandon: true })
    scope.stop()
  })
})
