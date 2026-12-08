import { createHash, randomBytes } from 'node:crypto'
import {
  InspectorProtocolError,
  type CompleteInspectorReviewTaskRequest,
  type InspectorCoverageStatus,
  type GetInspectorReviewFindingRequest,
  type InspectorFindingDetail,
  type InspectorFindingSummary,
  type InspectorReviewAgent,
  type InspectorReviewPairing,
  type InspectorReviewRequest,
  type InspectorReviewState,
  type InspectorReviewTask,
  type InspectorReviewTaskSummary
} from './protocol.js'

interface ReviewBinding {
  id: string
  agent: InspectorReviewAgent
  token: string
}

interface ReviewTaskRecord {
  public: InspectorReviewTask
  findingCount: number
  detailKeys: Map<string, string>
  reviewMarkers: Map<string, ReviewMarker>
  reviewedIds: string[]
  reviewAmbiguous: boolean
  bindingToken: string
  key: string
}

interface ReviewMarker {
  fingerprint: string
  originalUnique: boolean
  fallbackEligible: boolean
  ambiguous: boolean
}

interface CapturedDetail {
  detail: InspectorFindingDetail
  references: number
}

interface ReviewPairingRecord {
  code: string
  expiresAt: number
  previousBindingId?: string
}

export interface InspectorReviewCandidate {
  id: string
  fingerprint: string
}

interface ReviewWaiter {
  resolve: (task: InspectorReviewTask | undefined) => void
  timer: ReturnType<typeof setTimeout>
}

export interface InspectorReviewVerification {
  coverageStatus: InspectorCoverageStatus
  findings: readonly InspectorFindingSummary[]
  canConfirmMissing: (finding: InspectorFindingSummary) => boolean
  isSuppressed: (finding: InspectorFindingSummary) => boolean
}

export interface InspectorReviewQueueOptions {
  now: () => Date
  onChange: () => void
  verify: () => Promise<InspectorReviewVerification>
  canClaim: (task: InspectorReviewTask) => boolean
  candidates: () => readonly InspectorReviewCandidate[]
}

const pairingLifetimeMs = 5 * 60_000
const completedTaskHistoryLimit = 50
const activeTaskLimit = 20

export class InspectorReviewQueue {
  private readonly now: () => Date
  private readonly onChange: () => void
  private readonly verify: () => Promise<InspectorReviewVerification>
  private readonly canClaim: (task: InspectorReviewTask) => boolean
  private readonly candidates: () => readonly InspectorReviewCandidate[]
  private readonly tasks = new Map<string, ReviewTaskRecord>()
  private readonly taskByKey = new Map<string, string>()
  private waiter?: ReviewWaiter
  private readonly capturedDetails = new Map<string, CapturedDetail>()
  private currentCandidateIds = new Set<string>()
  private currentCandidateIdsByFingerprint = new Map<string, string[]>()
  private candidatesReady = false
  private pairing?: ReviewPairingRecord
  private pairingTimer?: ReturnType<typeof setTimeout>
  private activeBinding?: ReviewBinding
  private revision = 0
  private closed = false

  constructor(options: InspectorReviewQueueOptions) {
    this.now = options.now
    this.onChange = options.onChange
    this.verify = options.verify
    this.canClaim = options.canClaim
    this.candidates = options.candidates
  }

  get stateRevision(): number {
    return this.revision
  }

  getState(): InspectorReviewState {
    this.assertOpen()
    this.expirePairingIfNeeded()
    const binding = this.activeBinding
    return {
      revision: this.revision,
      ...(binding ? { session: { id: binding.id, agent: binding.agent, waiting: Boolean(this.waiter) } } : {}),
      tasks: [...this.tasks.values()].map(record => taskSummary(record.public, record.reviewAmbiguous, record.findingCount)),
      reviewedFindingIds: [...new Set([...this.tasks.values()]
        .filter(record => record.public.action === 'not-a-problem' && record.public.status === 'reviewed')
        .flatMap(record => record.reviewedIds))],
      pairingPending: Boolean(this.pairing)
    }
  }

  preparePairing(code?: string): InspectorReviewPairing {
    this.assertOpen()
    this.expirePairingIfNeeded()
    if (!this.pairing && code !== undefined) {
      throw new InspectorProtocolError('review-conflict', 'The Inspector pairing code expired. Request a new code from current review state.')
    }
    if (this.pairing && code !== this.pairing.code) {
      throw new InspectorProtocolError('review-conflict', 'Another Inspector tab replaced the pairing code. Refresh review state before requesting a new code.')
    }
    this.clearPairingTimer()
    const nextCode = `vdp1:${randomBytes(18).toString('base64url')}`
    const expiresAt = this.now().getTime() + pairingLifetimeMs
    this.pairing = {
      code: nextCode,
      expiresAt,
      ...(this.activeBinding ? { previousBindingId: this.activeBinding.id } : {})
    }
    this.schedulePairingExpiry()
    this.changed()
    return this.publicPairing(this.pairing)
  }

  cancelPairing(code: string): void {
    this.assertOpen()
    this.expirePairingIfNeeded()
    if (!this.pairing || this.pairing.code !== code) {
      throw new InspectorProtocolError('review-conflict', 'The Inspector pairing code changed or expired.')
    }
    this.clearPairing()
    this.changed()
  }

  bind(code: string, agent: InspectorReviewAgent): { id: string; agent: InspectorReviewAgent; token: string } {
    this.assertOpen()
    this.expirePairingIfNeeded()
    if (!this.pairing || this.pairing.code !== code) {
      throw new InspectorProtocolError('review-unauthorized', 'The Inspector pairing code is invalid or expired.')
    }
    this.clearPairing()
    const id = `vdb1:${randomBytes(18).toString('base64url')}`
    const token = `vdt1:${randomBytes(32).toString('base64url')}`
    this.takeWaiter()?.resolve(undefined)
    this.activeBinding = { id, agent, token }
    this.changed()
    return { id, agent, token }
  }

  submit(request: InspectorReviewRequest, details: readonly InspectorFindingDetail[]): InspectorReviewTaskSummary {
    this.assertOpen()
    this.expirePairingIfNeeded()
    if (this.pairing) {
      throw new InspectorProtocolError('review-conflict', 'Finish or cancel the pending Agent pairing before submitting review work.')
    }
    const binding = this.activeBinding
    if (!binding) {
      throw new InspectorProtocolError('review-unavailable', 'Pair the current Agent session before sending findings for review.')
    }
    const bindingToken = binding.token
    if (request.bindingId !== binding.id) {
      throw new InspectorProtocolError('review-conflict', 'The paired Agent changed. Refresh review state before submitting.', {
        requestedBindingId: request.bindingId,
        currentBindingId: binding.id
      })
    }
    this.ensureCandidates()
    const findings = details.map(({ evidence: _evidence, suggestions: _suggestions, tags: _tags, location: _location, edits: _edits, ...summary }) => summary)
    const findingIds = findings.map(finding => finding.id).sort()
    const key = `${bindingToken}\0${request.snapshotId}\0${request.action}\0${findingIds.join('\0')}\0${request.note ?? ''}`
    const duplicateId = this.taskByKey.get(key)
    const duplicate = duplicateId ? this.tasks.get(duplicateId) : undefined
    if (duplicate && duplicate.public.status !== 'cancelled' && duplicate.public.status !== 'needs-review') {
      return taskSummary(duplicate.public, duplicate.reviewAmbiguous, duplicate.findingCount)
    }
    const activeCount = [...this.tasks.values()].filter(record => !isTerminal(record.public.status)).length
    if (activeCount >= activeTaskLimit) {
      throw new InspectorProtocolError('review-unavailable', `The Inspector already has ${activeTaskLimit} active review tasks.`)
    }

    const at = this.now().toISOString()
    const task: InspectorReviewTask = {
      id: `vdr1:${randomBytes(18).toString('base64url')}`,
      snapshotId: request.snapshotId,
      action: request.action,
      status: 'queued',
      findings: findings.map(cloneFinding),
      ...(request.note ? { note: request.note } : {}),
      createdAt: at,
      updatedAt: at
    }
    const detailKeys = new Map<string, string>()
    const reviewMarkers = new Map<string, ReviewMarker>()
    for (const detail of details) {
      const detailKey = `${request.snapshotId}\0${detail.id}`
      const captured = this.capturedDetails.get(detailKey)
      if (captured) captured.references++
      else this.capturedDetails.set(detailKey, { detail: cloneFindingDetail(detail), references: 1 })
      detailKeys.set(detail.id, detailKey)
      const fingerprint = createReviewFingerprint(detail)
      const originalUnique = this.currentCandidateIdsByFingerprint.get(fingerprint)?.length === 1
      reviewMarkers.set(detail.id, { fingerprint, originalUnique, fallbackEligible: originalUnique, ambiguous: !originalUnique })
    }
    this.tasks.set(task.id, {
      public: task,
      findingCount: findings.length,
      detailKeys,
      reviewMarkers,
      reviewedIds: [],
      reviewAmbiguous: false,
      bindingToken,
      key
    })
    this.taskByKey.set(key, task.id)
    this.changed()
    this.deliverWaiting(bindingToken)
    return taskSummary(task)
  }

  cancel(id: string, abandon = false): InspectorReviewTaskSummary {
    this.assertOpen()
    const record = this.requireTask(id)
    if (record.public.status === 'cancelled') return taskSummary(record.public, record.reviewAmbiguous, record.findingCount)
    const reversibleReview = record.public.action === 'not-a-problem' && record.public.status === 'reviewed'
    const abandonedRunningTask = abandon && record.public.status === 'running'
    if (record.public.status !== 'queued' && record.public.status !== 'needs-review' && !reversibleReview && !abandonedRunningTask) {
      throw new InspectorProtocolError('review-conflict', 'Only queued tasks, unresolved tasks, and completed non-problem reviews can be cancelled.')
    }
    record.public = this.updateTask(
      record.public,
      'cancelled',
      abandonedRunningTask
        ? combineResult(record.public.result, 'Tracking stopped by the user. The Agent may still be working on source changes.')
        : record.public.result
    )
    this.changed()
    return taskSummary(record.public, record.reviewAmbiguous, record.findingCount)
  }

  wait(token: string, timeoutMs: number): Promise<InspectorReviewTask | undefined> {
    this.assertOpen()
    this.requireBinding(token)
    const running = this.runningTask(token)
    if (running?.public.status === 'running') return Promise.resolve(cloneTask(running.public))
    if (running) throw new InspectorProtocolError('review-conflict', 'Review verification is already in progress.')
    const queued = this.claimableTask(token)
    if (queued) return Promise.resolve(this.claim(queued))
    if (token !== this.activeBinding?.token) {
      throw new InspectorProtocolError('review-unauthorized', 'This Agent session was replaced and has no remaining work.')
    }
    if (timeoutMs === 0) return Promise.resolve(undefined)
    if (this.waiter) {
      throw new InspectorProtocolError('review-conflict', 'This Agent session already has a pending review wait.')
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.waiter = undefined
        this.changed()
        resolve(undefined)
      }, timeoutMs)
      this.waiter = { resolve, timer }
      this.changed()
    })
  }

  getFinding(request: GetInspectorReviewFindingRequest): InspectorFindingDetail {
    this.assertOpen()
    this.requireBinding(request.token)
    const record = this.requireTask(request.taskId)
    if (record.bindingToken !== request.token) {
      throw new InspectorProtocolError('review-unauthorized', 'This review task belongs to another Agent session.')
    }
    const detailKey = record.detailKeys.get(request.findingId)
    const detail = detailKey ? this.capturedDetails.get(detailKey)?.detail : undefined
    if (!detail) {
      throw new InspectorProtocolError(
        isTerminal(record.public.status) ? 'review-unavailable' : 'not-found',
        isTerminal(record.public.status)
          ? 'Review evidence is released after the task reaches a terminal state.'
          : `Review finding was not found: ${request.findingId}.`
      )
    }
    const evidenceOffset = request.evidenceOffset ?? 0
    const evidenceLimit = request.evidenceLimit ?? 20
    return cloneFindingDetail({
      ...detail,
      evidence: detail.evidence.slice(evidenceOffset, evidenceOffset + evidenceLimit),
      evidenceOffset,
      evidenceLimit
    })
  }

  async complete(request: CompleteInspectorReviewTaskRequest): Promise<InspectorReviewTask> {
    this.assertOpen()
    this.requireBinding(request.token)
    const record = this.requireTask(request.id)
    if (record.bindingToken !== request.token) {
      throw new InspectorProtocolError('review-unauthorized', 'This review task belongs to another Agent session.')
    }
    if (isTerminal(record.public.status)) return cloneTask(record.public)
    if (record.public.status !== 'running') {
      throw new InspectorProtocolError('review-conflict', 'Claim the review task before completing it.')
    }
    if (record.public.action === 'not-a-problem') {
      record.public = this.updateTask(
        record.public,
        'reviewed',
        combineResult(request.result, 'Recorded as reviewed. The diagnostic report and CI gates remain unchanged.')
      )
      this.ensureCandidates()
      this.remapReviewedRecord(record)
      this.changed()
      return cloneTask(record.public)
    }

    record.public = this.updateTask(record.public, 'verifying', request.result)
    this.changed()

    let verification: InspectorReviewVerification
    try {
      verification = await this.verify()
    } catch (cause) {
      this.assertOpen()
      const message = cause instanceof Error ? cause.message : String(cause)
      record.public = this.updateTask(record.public, 'needs-review', combineResult(request.result, `Rescan failed: ${message}`))
      this.changed()
      return cloneTask(record.public)
    }

    this.assertOpen()
    const suppressed = record.public.findings.some(finding => verification.isSuppressed(finding))
    const status = verification.coverageStatus !== 'complete'
        || suppressed
        || record.public.findings.some(finding => stillPresent(finding, verification.findings) || !verification.canConfirmMissing(finding))
        ? 'needs-review'
        : 'fixed'
    const verificationResult = status === 'fixed'
        ? 'Fresh complete scan covered the same files, executed the selected rules, and no longer reports the selected rule and file pairs.'
        : suppressed
          ? 'A selected finding was suppressed. Suppression is a review decision, not a source fix.'
          : verification.coverageStatus !== 'complete'
          ? `Fresh scan coverage is ${verification.coverageStatus}; the fix cannot be confirmed.`
          : 'A selected rule and file pair remains, or the report cannot prove that the same file and rule were checked.'
    record.public = this.updateTask(record.public, status, combineResult(request.result, verificationResult))
    this.changed()
    return cloneTask(record.public)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearPairingTimer()
    this.takeWaiter()?.resolve(undefined)
    this.activeBinding = undefined
    this.tasks.clear()
    this.taskByKey.clear()
    this.capturedDetails.clear()
  }

  reconcileSnapshot(): void {
    this.assertOpen()
    this.candidatesReady = false
    this.currentCandidateIds.clear()
    this.currentCandidateIdsByFingerprint.clear()
    const reviewed = [...this.tasks.values()].filter(record => (
      record.public.action === 'not-a-problem' && record.public.status === 'reviewed'
    ))
    if (reviewed.length > 0) this.ensureCandidates()
    let didChange = false
    for (const record of this.tasks.values()) {
      if (record.public.status === 'queued' && !this.canClaim(record.public)) {
        record.public = this.updateTask(record.public, 'needs-review', 'The Doctor snapshot changed before this task was claimed. Review the current findings and submit a new task.')
        didChange = true
      }
      if (record.public.action === 'not-a-problem' && record.public.status === 'reviewed') {
        didChange = this.remapReviewedRecord(record) || didChange
      }
    }
    // The report store publishes the new snapshot and review revision together.
    if (didChange) this.changed(false)
  }

  private ensureCandidates(): void {
    if (this.candidatesReady) return
    this.currentCandidateIds = new Set()
    this.currentCandidateIdsByFingerprint = new Map()
    for (const candidate of this.candidates()) {
      this.currentCandidateIds.add(candidate.id)
      const ids = this.currentCandidateIdsByFingerprint.get(candidate.fingerprint)
      if (ids) ids.push(candidate.id)
      else this.currentCandidateIdsByFingerprint.set(candidate.fingerprint, [candidate.id])
    }
    this.candidatesReady = true
  }

  private deliverWaiting(token: string): void {
    if (!this.waiter || token !== this.activeBinding?.token) return
    const queued = this.claimableTask(token)
    if (queued && token === this.activeBinding?.token) this.takeWaiter()?.resolve(this.claim(queued))
  }

  private takeWaiter(): ReviewWaiter | undefined {
    const waiter = this.waiter
    this.waiter = undefined
    if (waiter) clearTimeout(waiter.timer)
    return waiter
  }

  private claim(record: ReviewTaskRecord): InspectorReviewTask {
    record.public = this.updateTask(record.public, 'running')
    this.changed()
    return cloneTask(record.public)
  }

  private queuedTask(token: string): ReviewTaskRecord | undefined {
    return [...this.tasks.values()].find(record => record.bindingToken === token && record.public.status === 'queued')
  }

  private claimableTask(token: string): ReviewTaskRecord | undefined {
    let queued = this.queuedTask(token)
    while (queued && !this.canClaim(queued.public)) {
      queued.public = this.updateTask(queued.public, 'needs-review', 'The Doctor snapshot changed before this task was claimed. Review the current findings and submit a new task.')
      this.changed()
      queued = this.queuedTask(token)
    }
    return queued
  }

  private runningTask(token: string): ReviewTaskRecord | undefined {
    return [...this.tasks.values()].find(record => record.bindingToken === token && ['running', 'verifying'].includes(record.public.status))
  }

  private requireBinding(token: string): void {
    if (this.activeBinding?.token === token) return
    // A replaced session may finish or replay its own retained tasks, but cannot receive new work.
    for (const record of this.tasks.values()) if (record.bindingToken === token) return
    throw new InspectorProtocolError('review-unauthorized', 'The Agent session token is invalid.')
  }

  private requireTask(id: string): ReviewTaskRecord {
    const task = this.tasks.get(id)
    if (!task) throw new InspectorProtocolError('not-found', `Review task was not found: ${id}.`, { id })
    return task
  }

  private updateTask(task: InspectorReviewTask, status: InspectorReviewTask['status'], result = task.result): InspectorReviewTask {
    const updated = {
      ...task,
      status,
      ...(result ? { result } : {}),
      ...(isTerminal(status) ? { findings: [] } : {}),
      updatedAt: this.now().toISOString()
    }
    if (isTerminal(status)) {
      this.releaseTaskDetails(task.id)
      // History is ordered by completion, not submission, even when timestamps tie.
      const record = this.tasks.get(task.id)
      if (record) {
        this.tasks.delete(task.id)
        this.tasks.set(task.id, record)
      }
    }
    return updated
  }

  private releaseTaskDetails(taskId: string): void {
    const record = this.tasks.get(taskId)
    if (!record || record.detailKeys.size === 0) return
    for (const detailKey of record.detailKeys.values()) {
      const captured = this.capturedDetails.get(detailKey)
      if (!captured) continue
      captured.references--
      if (captured.references === 0) this.capturedDetails.delete(detailKey)
    }
    record.detailKeys.clear()
  }

  private remapReviewedRecord(record: ReviewTaskRecord): boolean {
    const reviewedIds: string[] = []
    let ambiguous = false
    for (const [findingId, marker] of record.reviewMarkers) {
      if (this.currentCandidateIds.has(findingId)) {
        reviewedIds.push(findingId)
        continue
      }
      const matches = this.currentCandidateIdsByFingerprint.get(marker.fingerprint) ?? []
      if (marker.fallbackEligible && matches.length === 1) reviewedIds.push(matches[0]!)
      else if (!marker.originalUnique || matches.length > 1 || (marker.ambiguous && matches.length > 0)) {
        marker.fallbackEligible = false
        marker.ambiguous = true
        ambiguous = true
      } else if (matches.length === 0) marker.fallbackEligible = false
    }
    reviewedIds.sort()
    const changed = ambiguous !== record.reviewAmbiguous
      || reviewedIds.length !== record.reviewedIds.length
      || reviewedIds.some((id, index) => id !== record.reviewedIds[index])
    record.reviewedIds = reviewedIds
    record.reviewAmbiguous = ambiguous
    return changed
  }

  private publicPairing(pairing: ReviewPairingRecord): InspectorReviewPairing {
    return {
      code: pairing.code,
      expiresAt: new Date(pairing.expiresAt).toISOString(),
      revision: this.revision,
      ...(pairing.previousBindingId ? { previousBindingId: pairing.previousBindingId } : {})
    }
  }

  private schedulePairingExpiry(): void {
    this.clearPairingTimer()
    if (!this.pairing) return
    const delay = Math.max(0, this.pairing.expiresAt - this.now().getTime())
    this.pairingTimer = setTimeout(() => {
      if (this.closed || !this.pairing || this.pairing.expiresAt > this.now().getTime()) return
      this.clearPairing()
      this.changed()
    }, delay)
    this.pairingTimer.unref?.()
  }

  private expirePairingIfNeeded(): void {
    if (!this.pairing || this.pairing.expiresAt > this.now().getTime()) return
    this.clearPairing()
    this.changed()
  }

  private clearPairing(): void {
    this.pairing = undefined
    this.clearPairingTimer()
  }

  private clearPairingTimer(): void {
    if (this.pairingTimer) clearTimeout(this.pairingTimer)
    this.pairingTimer = undefined
  }

  private changed(publish = true): void {
    if (this.closed) return
    this.pruneCompletedTasks()
    this.revision++
    if (publish) this.onChange()
  }

  private pruneCompletedTasks(): void {
    if (this.tasks.size <= completedTaskHistoryLimit) return
    const completed = [...this.tasks.values()].filter(record => isTerminal(record.public.status))
    const excess = completed.length - completedTaskHistoryLimit
    for (let index = 0; index < excess; index++) {
      const record = completed[index]!
      this.releaseTaskDetails(record.public.id)
      this.tasks.delete(record.public.id)
      if (this.taskByKey.get(record.key) === record.public.id) this.taskByKey.delete(record.key)
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new InspectorProtocolError('closed', 'The Inspector review queue is closed.')
  }
}

function stillPresent(original: InspectorFindingSummary, current: readonly InspectorFindingSummary[]): boolean {
  return current.some(finding => finding.id === original.id || (
    finding.ruleCode === original.ruleCode
      && original.file !== undefined
      && finding.file === original.file
  ) || (
    finding.ruleCode === original.ruleCode
      && original.file === undefined
      && finding.file === undefined
      && finding.message === original.message
      && finding.source === original.source
  ))
}

function isTerminal(status: InspectorReviewTask['status']): boolean {
  return ['fixed', 'reviewed', 'needs-review', 'cancelled'].includes(status)
}

function combineResult(agentResult: string | undefined, verification: string): string {
  return agentResult ? `${agentResult}\n${verification}` : verification
}

function cloneTask(task: InspectorReviewTask): InspectorReviewTask {
  return { ...task, findings: task.findings.map(cloneFinding) }
}

function cloneFinding(finding: InspectorFindingSummary): InspectorFindingSummary {
  return { ...finding }
}

function cloneFindingDetail(finding: InspectorFindingDetail): InspectorFindingDetail {
  return {
    ...finding,
    evidence: finding.evidence.map(item => ({ ...item, ...(item.git ? { git: { ...item.git } } : {}) })),
    suggestions: finding.suggestions.map(item => ({ ...item })),
    tags: [...finding.tags],
    ...(finding.location ? {
      location: {
        ...finding.location,
        ...(finding.location.start ? { start: { ...finding.location.start } } : {}),
        ...(finding.location.end ? { end: { ...finding.location.end } } : {})
      }
    } : {}),
    edits: finding.edits.map(edit => ({ ...edit, start: { ...edit.start }, end: { ...edit.end } }))
  }
}

function taskSummary(
  task: InspectorReviewTask,
  reviewAmbiguous = false,
  findingCount = task.findings.length
): InspectorReviewTaskSummary {
  return {
    id: task.id,
    snapshotId: task.snapshotId,
    action: task.action,
    status: task.status,
    findingCount,
    ...(reviewAmbiguous ? { reviewAmbiguous: true } : {}),
    ...(task.result ? { result: boundText(task.result, 1_000) } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  }
}

export function createReviewFingerprint(finding: {
  ruleCode: string
  message: string
  file?: string
  source: string
  evidence: readonly { kind: string; file?: string; message?: string }[]
}): string {
  const evidence = finding.evidence.map(item => ({
    kind: item.kind,
    ...(item.file ? { file: normalizeReviewPath(item.file) } : {}),
    ...(item.message ? { message: item.message.trim() } : {})
  })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  const canonical = JSON.stringify({
    ruleCode: finding.ruleCode,
    message: finding.message.trim(),
    ...(finding.file ? { file: normalizeReviewPath(finding.file) } : {}),
    source: finding.source,
    evidence
  })
  return `vdf1:${createHash('sha256').update(canonical).digest('hex')}`
}

function normalizeReviewPath(value: string): string {
  return value.replaceAll('\\', '/')
}

function boundText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}
