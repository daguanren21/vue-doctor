# Performance and analysis sessions

[Quick start](../../README.md) · [Guide](./README.md) · [简体中文](./performance.zh-CN.md)

Doctor Run uses a bounded Piscina worker pool when at least 512 source files and 1 MB of uncached source need analysis. Per-file source analysis and versioned component contracts are cached in the operating system's user cache, so unchanged files are reused by later CLI, Inspector, build-tool, and `--changed` runs. Cache keys include source contents, file paths, Vue version, package version, and contract evidence contents. Declaration caches also validate the files actually read by TypeScript, transitive declarations, configuration and module-resolution probes. Changed inputs are reanalyzed; unverifiable local or linked packages bypass persistent contract reuse. Results returned to separate callers are isolated.

For static component libraries, Doctor indexes exports and aliases before reading detailed TypeScript contracts for the component names used in the scan. A partial selection never replaces a full-library cache entry. Runtime forwarding analysis still uses the full library.

Cache storage is optional. Invalid cached facts are discarded and reanalyzed; unavailable or unwritable cache locations do not prevent source analysis. Source read and parse failures still appear in the report, and invalid cache API arguments remain errors.

Set `VUE_DOCTOR_DISABLE_CACHE=1` to bypass the disk cache. Advanced CI tuning can use `VUE_DOCTOR_MAX_THREADS`, `VUE_DOCTOR_PARALLEL_THRESHOLD`, and `VUE_DOCTOR_PARALLEL_MIN_BYTES`; defaults are up to four worker threads, 512 files, and 1 MB of uncached source. Smaller batches use fewer workers, and idle threads are released automatically.

Build adapters and the CLI Inspector own an analysis session. Concurrent requests in the same generation share the running analysis. File changes start a new generation; older responses cannot replace newer Inspector results. Sessions reuse bounded content-keyed source facts and a lazy worker pool, then release them on host shutdown. Every explicit rerun reloads configuration and revalidates contract dependencies.

Sessions reuse built-in component checks for unchanged files when component matches, library contracts, enabled rules, application and Vue version still agree. `session.getStats().componentChecks` counts cumulative file-level `hits` and `misses` for files with matched components. External rule packs still run on every scan.

Custom hosts can own the same lifecycle:

```ts
import { createDoctorAnalysisSession } from '@daguanren21/vue-doctor'

const session = createDoctorAnalysisSession({ root: '/path/to/project', scope: 'src' })
try {
  const report = await session.run()
  session.invalidate('src/App.vue')
  const updated = await session.run()
  console.log(report.run, updated.run, session.getStats())
} finally {
  await session.close()
}
```

Operational timings and cache counters are available through `getStats()` and are kept outside the report.

## Performance regression checks

From the Vue Doctor workspace, run `pnpm bench:ci` to build and check the public fixtures, or `pnpm bench:check` after building. The checks also run in `pnpm check`. A failed check exits nonzero.

`bench/doctor-run.baseline.json` sets the session limits: cold scan ≤ 5,500 ms, refresh P50 ≤ 250 ms and P95 ≤ 300 ms, peak process RSS ≤ 1,536 MiB. The 600-component fixture measures 30 unchanged refreshes including the first, using nearest-rank percentiles. Reports must match the cold scan, and the declaration edit must match a fresh uncached serial scan. Each single-file edit must reparse exactly one file. The Vite check also limits live heap growth to 10 MiB between post-GC samples after startup and after 1,000 edits, before shutdown.

To measure a local project after building, run `VUE_DOCTOR_BENCH_ROOT=/path/to/project pnpm bench:target`. This scans `src` with a temporary cache and configuration, project ESLint and Git attribution disabled. It checks the same timing and RSS limits and compares unchanged reports. It does not edit the project or run the synthetic edit tests against it. Only aggregate measurements are printed on success. Run on an idle machine for comparable timings.
