import { EventEmitter } from 'node:events'
import type * as fs from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDoctorAnalysisSession, runDoctor } from '@daguanren21/vue-doctor-runner'
import { expect, test, vi } from 'vitest'
import { runCli } from './cli-runtime.js'
import type { InspectorServerOptions } from './inspect-server.js'

const watch = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof fs>(), watch }))

test.each(['startup', 'error', 'close'] as const)('the CLI Inspector falls back to cold scans after watcher %s failure', async failure => {
  const root = await mkdtemp(join(tmpdir(), 'vue-doctor-inspect-refresh-'))
  const session = createDoctorAnalysisSession({ root, scope: 'src', config: { gitAttribution: false } })
  const watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
  const stderr: string[] = []
  let inspector!: InspectorServerOptions
  watch.mockImplementationOnce((_root, _options, onChange) => {
    if (failure === 'startup') throw new Error('watch unavailable')
    return watcher.on('change', onChange)
  })
  try {
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'package.json'), '{}')
    const source = join(root, 'src/App.vue')
    await writeFile(source, '<template><div /></template>')
    await writeFile(join(root, 'src/Other.vue'), '<template><button /></template>')
    const result = await runCli(['--inspect'], {
      cwd: root, stdout: () => {}, stderr: message => stderr.push(message)
    }, {
      runDoctor,
      createAnalysisSession: () => session,
      startInspector: async options => {
        inspector = options
        return { url: 'http://localhost/', close: options.onClose! }
      }
    })
    expect(result).toBe(0)
    if (failure !== 'startup') {
      await writeFile(source, '<script setup>const = broken</script>')
      watcher.emit('change', 'change', 'src/App.vue')
      expect((await inspector.run!()).coverage.source.status).toBe('partial')
      expect(session.getStats().source.factCacheHits).toBe(1)
      watcher.emit(failure, new Error('watch unavailable'))
    }
    if (failure !== 'close') expect(stderr.join('')).toContain('Inspector file watching unavailable: watch unavailable')
    const hits = session.getStats().source.factCacheHits
    await writeFile(source, '<template><span /></template>')
    const read = inspector.getReport!()
    expect(inspector.getReport!()).toBe(read)
    expect((await read).coverage.source.status).toBe('complete')
    await inspector.run!()
    expect(session.getStats().source.factCacheHits).toBe(hits)
    await inspector.onClose!()
    if (failure === 'error') expect(watcher.close).toHaveBeenCalledOnce()
    await expect(session.run()).rejects.toThrow('closed')
  } finally {
    await session.close()
    await rm(root, { recursive: true, force: true })
  }
})
