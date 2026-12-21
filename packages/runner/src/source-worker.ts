import { isMainThread, workerData } from 'node:worker_threads'
import { analyzeProjectModuleContext, clearWorkerSfcCache, VueScriptHandoff, type SourceModuleContext } from '@daguanren21/vue-doctor-source'
import type { EntryTask } from './source-workspace.js'
import {
  analyzeDoctorSourceTask,
  type DoctorSourceFileAnalysis,
  type DoctorSourceTask
} from './source-analysis.js'

export default function analyzeSourceInWorker(
  tasks: DoctorSourceTask[] | EntryTask
): DoctorSourceFileAnalysis[] | (SourceModuleContext & { analysis?: DoctorSourceFileAnalysis }) {
  try {
    if (!Array.isArray(tasks)) {
      const handoff = tasks.vue ? new VueScriptHandoff('syntax-only') : undefined
      const context = analyzeProjectModuleContext(tasks.file, tasks.source, {
        vueImportRoots: tasks.vueImportRoots, scriptHandoff: handoff
      })
      if (!tasks.vue) return context
      return { ...context, analysis: analyzeDoctorSourceTask({ file: tasks.file, source: tasks.source, ...tasks.vue }, handoff) }
    }
    return tasks.map(task => analyzeDoctorSourceTask(task))
  } finally {
    // Only our dedicated pool owns the isolate's compiler cache. The worker
    // entry can also be imported by a host, including one running in a thread.
    if (!isMainThread && workerData?.vueDoctorSourceWorker === true) clearWorkerSfcCache()
  }
}
