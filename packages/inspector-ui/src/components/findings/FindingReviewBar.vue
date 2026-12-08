<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { InspectorReviewPairing, InspectorReviewState, InspectorReviewTaskSummary } from '@daguanren21/vue-doctor-inspector-protocol'
import type { InspectorMessages } from '../../i18n'
import { inspectorButton } from '../../lib/variants'

const props = defineProps<{
  state: InspectorReviewState
  pairing?: InspectorReviewPairing
  selectedCount: number
  selectionLimit: number
  submitRevision: number
  busy: boolean
  error?: string
  labels: InspectorMessages
}>()
const emit = defineEmits<{
  pair: []
  cancelPairing: []
  submit: [action: 'fix' | 'not-a-problem', note?: string]
  cancel: [task: InspectorReviewTaskSummary]
  retry: []
}>()
const note = shallowRef('')
const submittedNote = shallowRef<string>()
const activeTasks = computed(() => props.state.tasks.filter(task => !['fixed', 'reviewed', 'needs-review', 'cancelled'].includes(task.status)).reverse())
const taskHistory = computed(() => props.state.tasks.filter(task => ['fixed', 'reviewed', 'needs-review', 'cancelled'].includes(task.status)).reverse())
const pairingExpiry = computed(() => props.pairing ? new Date(props.pairing.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function submit(action: 'fix' | 'not-a-problem') {
  const value = action === 'not-a-problem' ? note.value : undefined
  submittedNote.value = value
  emit('submit', action, value)
}

watch(() => props.submitRevision, () => {
  if (submittedNote.value !== undefined && note.value === submittedNote.value) note.value = ''
  submittedNote.value = undefined
})

function statusLabel(status: InspectorReviewTaskSummary['status']) {
  return props.labels[`reviewStatus_${status.replace('-', '_')}` as keyof InspectorMessages]
}
</script>

<template>
  <section class="review-bar" :aria-label="labels.agentReview">
    <div class="review-bar__session">
      <template v-if="pairing">
        <span>{{ labels.pairCurrentAgent }}</span>
        <code class="review-bar__code">{{ pairing.code }}</code>
        <span class="review-bar__instruction">{{ labels.pairingInstruction }}</span>
        <span class="review-bar__expiry">{{ labels.pairingExpires }} {{ pairingExpiry }}</span>
        <button type="button" :class="inspectorButton({ intent: 'ghost' })" :disabled="busy" @click="emit('pair')">{{ labels.newPairingCode }}</button>
        <button type="button" :class="inspectorButton({ intent: 'ghost' })" :disabled="busy" @click="emit('cancelPairing')">{{ labels.cancelPairing }}</button>
      </template>
      <template v-else-if="state.pairingPending">
        <span class="review-bar__status"><i />{{ labels.pairingInAnotherTab }}</span>
      </template>
      <template v-else-if="state.session">
        <span class="review-bar__status" :data-waiting="state.session.waiting"><i />{{ state.session.agent }} · {{ state.session.waiting ? labels.agentWaiting : labels.agentConnected }}</span>
        <button type="button" :class="inspectorButton({ intent: 'ghost' })" :disabled="busy" @click="emit('pair')">{{ labels.changeAgent }}</button>
      </template>
      <button v-else type="button" :class="inspectorButton({ intent: 'active' })" :disabled="busy" @click="emit('pair')">{{ labels.connectAgent }}</button>
    </div>

    <div v-if="selectedCount" class="review-bar__actions">
      <span class="num">{{ selectedCount }} / {{ selectionLimit }} {{ labels.selected }}</span>
      <button type="button" :class="inspectorButton({ intent: 'active' })" :disabled="busy || !state.session || Boolean(pairing) || state.pairingPending" @click="submit('fix')">{{ labels.fixWithAgent }}</button>
      <input v-model="note" type="text" maxlength="2000" :placeholder="labels.nonIssueReason" :aria-label="labels.nonIssueReason" />
      <button type="button" :class="inspectorButton()" :disabled="busy || !state.session || Boolean(pairing) || state.pairingPending" @click="submit('not-a-problem')">{{ labels.markNotProblem }}</button>
      <span v-if="selectedCount >= selectionLimit" class="review-bar__limit" role="status">{{ labels.reviewSelectionLimit.replace('{count}', String(selectionLimit)) }}</span>
    </div>

    <div v-if="error" class="review-bar__error" role="status">
      <span>{{ error }}</span><button type="button" :class="inspectorButton({ intent: 'danger' })" @click="emit('retry')">{{ labels.retry }}</button>
    </div>

    <ul v-if="activeTasks.length" class="review-bar__tasks" :aria-label="labels.reviewTasks" aria-live="polite">
      <li v-for="task in activeTasks" :key="task.id">
        <span class="review-bar__task-status" :data-status="task.status">{{ statusLabel(task.status) }}</span>
        <span>{{ task.findingCount }} {{ task.findingCount === 1 ? labels.findingSingular : labels.findingsCount }}</span>
        <span v-if="task.result" class="review-bar__task-result">{{ task.result }}</span>
        <button v-if="task.status === 'queued'" type="button" :class="inspectorButton({ intent: 'ghost', size: 'sm' })" :disabled="busy" @click="emit('cancel', task)">{{ labels.cancel }}</button>
        <button v-else-if="task.status === 'running'" type="button" :class="inspectorButton({ intent: 'ghost', size: 'sm' })" :disabled="busy" :title="labels.stopTrackingHint" :aria-label="labels.stopTrackingHint" @click="emit('cancel', task)">{{ labels.stopTracking }}</button>
      </li>
    </ul>
    <details v-if="taskHistory.length" class="review-bar__history">
      <summary>{{ labels.reviewHistory }} · {{ taskHistory.length }}</summary>
      <ul class="review-bar__tasks">
        <li v-for="task in taskHistory" :key="task.id">
          <span class="review-bar__task-status" :data-status="task.status">{{ statusLabel(task.status) }}</span>
          <span v-if="task.reviewAmbiguous" class="review-bar__task-status" data-status="needs-review">{{ labels.reviewMarkNeedsReview }}</span>
          <span>{{ task.findingCount }} {{ task.findingCount === 1 ? labels.findingSingular : labels.findingsCount }}</span>
          <span v-if="task.result" class="review-bar__task-result">{{ task.result }}</span>
          <button v-if="task.status === 'reviewed' || task.status === 'needs-review'" type="button" :class="inspectorButton({ intent: 'ghost', size: 'sm' })" :disabled="busy" @click="emit('cancel', task)">{{ task.status === 'reviewed' ? labels.undoNonIssue : labels.dismissReviewTask }}</button>
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.review-bar { flex: none; border-bottom: 1px solid var(--doctor-border); background: var(--doctor-surface); padding: 9px 12px; font-size: 12px; }
.review-bar__session, .review-bar__actions { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 8px; }
.review-bar__actions { margin-top: 8px; }
.review-bar__actions input { min-width: 9rem; flex: 1; height: 34px; border: 1px solid var(--doctor-border-strong); border-radius: 5px; background: var(--doctor-bg); padding: 0 9px; color: var(--doctor-text); }
.review-bar__limit { color: var(--doctor-warning-fg); }
.review-bar__status { display: inline-flex; align-items: center; gap: 6px; color: var(--doctor-muted); }
.review-bar__status i { width: 7px; height: 7px; border-radius: 50%; background: var(--doctor-warning-fg); }
.review-bar__status[data-waiting='true'] i { background: var(--doctor-accent); }
.review-bar__code { max-width: 100%; overflow-wrap: anywhere; border: 1px solid var(--doctor-border-strong); border-radius: 4px; background: var(--doctor-bg); padding: 4px 7px; color: var(--doctor-text); letter-spacing: 0.08em; }
.review-bar__instruction { min-width: 0; flex-basis: 100%; color: var(--doctor-muted); overflow-wrap: anywhere; }
.review-bar__expiry { color: var(--doctor-faint); white-space: nowrap; }
.review-bar__error { display: flex; align-items: center; gap: 8px; margin-top: 8px; color: var(--doctor-error-fg); }
.review-bar__error span { flex: 1; }
.review-bar__tasks { display: grid; max-height: min(14rem, 24vh); overflow: auto; gap: 5px; margin: 8px 0 0; padding: 0; list-style: none; }
.review-bar__tasks li { display: flex; min-width: 0; align-items: center; gap: 8px; color: var(--doctor-muted); }
.review-bar__task-status { border-radius: 999px; background: var(--doctor-panel); padding: 2px 7px; }
.review-bar__task-status[data-status='fixed'], .review-bar__task-status[data-status='reviewed'] { background: var(--doctor-accent-muted); color: var(--doctor-accent-fg); }
.review-bar__task-status[data-status='needs-review'] { background: var(--doctor-warning-bg); color: var(--doctor-warning-fg); }
.review-bar__task-result { min-width: 0; flex: 1; white-space: normal; overflow-wrap: anywhere; }
.review-bar__tasks button { margin-left: auto; }
.review-bar__history { margin-top: 7px; color: var(--doctor-muted); }
.review-bar__history summary { width: max-content; cursor: pointer; }
@media (max-width: 720px) {
  .review-bar__actions input { flex-basis: 100%; }
}
</style>
