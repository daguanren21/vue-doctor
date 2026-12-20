import type { DoctorReport, DoctorRunOptions } from '@daguanren21/vue-doctor-core'
import type { VueDoctorViteServices } from './vite.js'

export interface HostDoctorAnalysisSession {
  run(): Promise<DoctorReport>
  invalidate(pathOrPaths?: string | readonly string[]): void
  close(): Promise<void>
}

export interface InspectorRefresh {
  invalidate(path?: string): void
  getReport(): Promise<DoctorReport>
  run(): Promise<DoctorReport>
}

/** @internal Shared by the Vite and standalone Inspector hosts. */
export function createInspectorRefresh(session: HostDoctorAnalysisSession, isWatching: () => boolean): InspectorRefresh {
  let unwatchedRead: Promise<DoctorReport> | undefined

  function run() {
    if (isWatching()) {
      // Force a new generation without evicting facts outside the watcher's changes.
      unwatchedRead = undefined
      session.invalidate([])
      return session.run()
    }

    session.invalidate()
    const current = session.run().finally(() => {
      if (unwatchedRead === current) unwatchedRead = undefined
    })
    unwatchedRead = current
    return current
  }

  return {
    invalidate(path?: string) {
      unwatchedRead = undefined
      if (path) session.invalidate(path)
      else session.invalidate()
    },
    // An explicit run supersedes a read, but concurrent reads share one generation.
    getReport: () => isWatching() ? session.run() : unwatchedRead ?? run(),
    run
  }
}

export function createHostDoctorSession(services: VueDoctorViteServices, options: DoctorRunOptions): HostDoctorAnalysisSession {
  if (services.createAnalysisSession) return services.createAnalysisSession(options)
  // Preserve custom runDoctor service injection while still sharing concurrent requests.
  let generation = 0
  let closed = false
  let closing: Promise<void> | undefined
  const pending = new Map<number, Promise<DoctorReport>>()
  return {
    run() {
      if (closed) return Promise.reject(new Error('Doctor analysis session is closed.'))
      const existing = pending.get(generation)
      if (existing) return existing
      const current = generation
      const promise = Promise.resolve().then(() => services.runDoctor(options)).finally(() => {
        if (pending.get(current) === promise) pending.delete(current)
      })
      pending.set(current, promise)
      return promise
    },
    invalidate() { generation++ },
    close() {
      if (closing) return closing
      closed = true
      closing = Promise.allSettled([...pending.values()]).then(() => { pending.clear() })
      return closing
    }
  }
}
