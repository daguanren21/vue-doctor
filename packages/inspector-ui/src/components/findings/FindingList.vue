<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue'
import type { InspectorFindingSummary, InspectorPage } from '@daguanren21/vue-doctor-inspector-protocol'
import type { InspectorMessages } from '../../i18n'
import { inspectorIcons } from '../../lib/icons'
import { severityBadge } from '../../lib/variants'
import EmptyState from '../EmptyState.vue'
import PaginationBar from '../workspace/PaginationBar.vue'

const props = defineProps<{
  page: InspectorPage<InspectorFindingSummary>
  selectedId?: string
  checkedIds: ReadonlySet<string>
  reviewedIds: ReadonlySet<string>
  selectionLimit: number
  selectionFull: boolean
  loading: boolean
  error?: string
  labels: InspectorMessages
  coverageComplete: boolean
  globalFindingCount: number
}>()
const emit = defineEmits<{ select: [id: string]; check: [id: string, selected: boolean]; checkPage: [selected: boolean]; page: [offset: number]; retry: [] }>()

const pageChecked = computed(() => props.page.items.length > 0 && props.page.items.every(item => props.checkedIds.has(item.id)))
const pageCanSelect = computed(() => pageChecked.value || (
  props.checkedIds.size + props.page.items.filter(item => !props.checkedIds.has(item.id)).length <= props.selectionLimit
))

function severityIcon(severity: InspectorFindingSummary['severity']) {
  if (severity === 'error') return inspectorIcons.octagonAlert
  if (severity === 'warning') return inspectorIcons.alert
  return inspectorIcons.info
}

function moveSelection(event: KeyboardEvent, index: number, delta: number) {
  event.preventDefault()
  const next = Math.max(0, Math.min(props.page.items.length - 1, index + delta))
  const item = props.page.items[next]
  if (!item) return
  emit('select', item.id)
  const list = (event.currentTarget as HTMLElement).closest('[role="list"]')
  ;(list?.querySelectorAll<HTMLElement>('[data-finding-row]')[next])?.focus()
}
</script>

<template>
  <section class="finding-list" :aria-label="labels.findings">
    <header class="finding-list__header" aria-live="polite" aria-atomic="true">
      <label v-if="page.items.length" class="finding-list__check-all">
        <input type="checkbox" :checked="pageChecked" :disabled="!pageCanSelect" :aria-label="labels.selectPage" :aria-description="!pageCanSelect ? labels.reviewSelectionLimit.replace('{count}', String(selectionLimit)) : undefined" :title="!pageCanSelect ? labels.reviewSelectionLimit.replace('{count}', String(selectionLimit)) : undefined" @change="emit('checkPage', ($event.target as HTMLInputElement).checked)" />
      </label>
      <h1>{{ labels.findings }}</h1>
      <span class="num">{{ page.total }}</span>
      <span v-if="loading" class="finding-list__loading">{{ labels.refreshing }}</span>
    </header>
    <div class="finding-list__body">
      <EmptyState
        v-if="error && page.items.length === 0"
        variant="error"
        :title="labels.pageUnavailable"
        :description="`${labels.pageUnavailableHint} ${error}`"
        :action-label="labels.retry"
        @action="emit('retry')"
      />
      <EmptyState
        v-else-if="!loading && page.total === 0"
        :variant="globalFindingCount > 0 ? 'filter' : coverageComplete ? 'clean' : 'incomplete'"
        :title="globalFindingCount > 0 ? labels.noMatches : coverageComplete ? labels.reportClean : labels.notClean"
        :description="globalFindingCount > 0 ? labels.noMatchesHint : coverageComplete ? labels.reportCleanHint : labels.notCleanHint"
      />
      <div v-else role="list" :aria-label="labels.findings">
        <div
          v-for="(item, index) in page.items"
          :key="item.id"
          role="listitem"
          class="finding-row-wrap"
          :data-reviewed="reviewedIds.has(item.id)"
        >
          <label class="finding-row-wrap__check">
            <input type="checkbox" :checked="checkedIds.has(item.id)" :disabled="selectionFull && !checkedIds.has(item.id)" :aria-label="`${labels.selectForReview} ${item.ruleCode}${item.file ? ` ${item.file}` : ''}${item.line ? `:${item.line}` : ''}`" @change="emit('check', item.id, ($event.target as HTMLInputElement).checked)" />
          </label>
          <button
            type="button"
            class="finding-row"
            data-finding-row
            :data-severity="item.severity"
            :aria-current="selectedId === item.id ? 'true' : undefined"
            :tabindex="selectedId === item.id || (!selectedId && index === 0) ? 0 : -1"
            @click="emit('select', item.id)"
            @keydown.arrow-down="moveSelection($event, index, 1)"
            @keydown.arrow-up="moveSelection($event, index, -1)"
          >
            <span class="finding-row__top">
              <span :class="severityBadge({ severity: item.severity })"><Icon :icon="severityIcon(item.severity)" class="size-3" />{{ item.severity }}</span>
              <code :title="item.ruleCode">{{ item.ruleCode }}</code>
              <span class="finding-row__confidence"><i :data-confidence="item.confidence" />{{ item.confidence }}</span>
            </span>
            <span class="finding-row__message">{{ item.message }}</span>
            <span class="finding-row__path mono" :title="item.file ?? item.source">{{ item.file ?? item.source }}{{ item.line ? `:${item.line}` : '' }}</span>
            <span v-if="reviewedIds.has(item.id)" class="finding-row__reviewed">{{ labels.markedNotProblem }}</span>
          </button>
        </div>
      </div>
    </div>
    <p v-if="error && page.items.length" class="finding-list__inline-error" role="status">{{ labels.pageUnavailable }} · {{ error }}</p>
    <PaginationBar :offset="page.offset" :limit="page.limit" :total="page.total" :labels="labels" @page="emit('page', $event)" />
  </section>
</template>

<style scoped>
.finding-list { display: flex; min-width: 0; min-height: 0; flex-direction: column; overflow: hidden; border-right: 1px solid var(--doctor-border); background: var(--doctor-bg); }
.finding-list__header { display: flex; min-height: 54px; flex: none; align-items: center; gap: 8px; border-bottom: 1px solid var(--doctor-border); padding: 10px 18px; }
.finding-list__header h1 { margin: 0; font-size: 14px; font-weight: 600; }
.finding-list__header > span { color: var(--doctor-muted); font-size: 12px; }
.finding-list__loading { margin-left: auto; }
.finding-list__body { min-height: 0; flex: 1; overflow: auto; }
.finding-list__check-all { display: inline-flex; align-items: center; }
.finding-list__check-all input, .finding-row-wrap__check input { width: 16px; height: 16px; accent-color: var(--doctor-accent-fg); }
.finding-row-wrap { display: grid; grid-template-columns: 36px minmax(0, 1fr); border-bottom: 1px solid var(--doctor-border); }
.finding-row-wrap[data-reviewed='true'] { background: color-mix(in srgb, var(--doctor-accent-muted) 42%, transparent); }
.finding-row-wrap__check { display: flex; align-items: flex-start; justify-content: center; padding-top: 17px; }
.finding-row { position: relative; display: grid; width: 100%; gap: 7px; border: 0; border-left: 3px solid transparent; background: transparent; padding: 13px 15px 13px 0; color: var(--doctor-text); cursor: pointer; text-align: left; transition: background-color 120ms; }
.finding-row:hover { background: var(--doctor-surface); }
.finding-row[aria-current='true'] { border-left-color: var(--doctor-accent); background: var(--doctor-accent-muted); }
.finding-row__top { display: flex; min-width: 0; align-items: center; gap: 7px; }
.finding-row__top code { min-width: 0; overflow: hidden; color: var(--doctor-muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.finding-row__confidence { display: inline-flex; margin-left: auto; align-items: center; gap: 4px; color: var(--doctor-faint); font-size: 11px; }
.finding-row__confidence i { width: 6px; height: 6px; border-radius: 50%; background: var(--doctor-faint); }
.finding-row__confidence i[data-confidence='high'] { background: var(--doctor-accent); }
.finding-row__confidence i[data-confidence='medium'] { background: var(--doctor-warning-fg); }
.finding-row__message { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
.finding-row__path { overflow: hidden; color: var(--doctor-faint); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.finding-row__reviewed { width: max-content; border-radius: 999px; background: var(--doctor-accent-muted); padding: 2px 7px; color: var(--doctor-accent-fg); font-size: 11px; }
.finding-list__inline-error { margin: 0; border-top: 1px solid var(--doctor-error-fg); background: var(--doctor-error-bg); padding: 8px 16px; color: var(--doctor-error-fg); font-size: 12px; }
</style>
