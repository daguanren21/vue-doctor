import { expect, test } from 'vitest'
import {
  INSPECTOR_EDITORS,
  INSPECTOR_REVIEW_MAX_FINDINGS,
  InspectorProtocolError,
  VUE_DOCTOR_RPC_METHODS,
  VUE_DOCTOR_SHARED_STATE_KEY,
  assertOpenEditorRequest,
  assertCancelReviewPairingRequest,
  assertPrepareReviewSessionRequest,
  assertQueryFindingsRequest,
  assertSubmitReviewRequest,
  isInspectorEditor
} from './index.js'

const snapshotId = 'vds1:0123456789abcdef0123456789abcdef'

test('keeps the editor contract browser-safe and finite', () => {
  expect(INSPECTOR_EDITORS).toEqual(['vscode', 'cursor', 'webstorm'])
  expect(isInspectorEditor('cursor')).toBe(true)
  expect(isInspectorEditor('idea')).toBe(false)
  expect(() => assertOpenEditorRequest({ snapshotId, id: 'finding-1', editor: 'webstorm' })).not.toThrow()
})

test('publishes one shared source of truth for transport method names', () => {
  expect(VUE_DOCTOR_SHARED_STATE_KEY).toBe('state')
  expect(Object.keys(VUE_DOCTOR_RPC_METHODS)).toEqual([
    'getSnapshot', 'queryFindings', 'getFinding', 'getCoverage', 'queryRules', 'queryAudit',
    'getAudit', 'exportReport', 'run', 'getSnippet', 'openEditor',
    'getReviewState', 'prepareReviewSession', 'cancelReviewPairing', 'submitReview', 'cancelReview'
  ])
})

test('validates bounded review requests at the browser boundary', () => {
  const bindingId = 'vdb1:0123456789abcdefghijklmn'
  expect(() => assertSubmitReviewRequest({ bindingId, snapshotId, findingIds: ['finding-1'], action: 'fix' })).not.toThrow()
  expect(() => assertSubmitReviewRequest({ bindingId, snapshotId, findingIds: ['finding-1', 'finding-1'], action: 'fix' }))
    .toThrowError(expect.objectContaining({ code: 'invalid-request' }))
  expect(() => assertSubmitReviewRequest({
    bindingId,
    snapshotId,
    findingIds: Array.from({ length: INSPECTOR_REVIEW_MAX_FINDINGS + 1 }, (_, index) => `finding-${index}`),
    action: 'fix'
  })).toThrowError(expect.objectContaining({ code: 'invalid-request' }))
})

test('validates pairing rotation and cancellation codes', () => {
  const code = 'vdp1:0123456789abcdefghijklmn'
  expect(() => assertPrepareReviewSessionRequest(undefined)).not.toThrow()
  expect(() => assertPrepareReviewSessionRequest({ code })).not.toThrow()
  expect(() => assertCancelReviewPairingRequest({ code })).not.toThrow()
  expect(() => assertCancelReviewPairingRequest({ code: 'expired' }))
    .toThrowError(expect.objectContaining({ code: 'invalid-request' }))
})

test('rejects unknown request fields at the protocol boundary', () => {
  expect(() => assertQueryFindingsRequest({ snapshotId, unexpected: true })).toThrowError(
    new InspectorProtocolError('invalid-request', 'Unknown request field: unexpected.')
  )
})
