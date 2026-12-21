# Performance and analysis sessions

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./performance.zh-CN.md)

## Compare repeated scans

From a project with Vue Doctor installed, run these commands in an interactive shell without editing files or changing config between runs:

```sh
pnpm exec vue-doctor .
pnpm exec vue-doctor .
VUE_DOCTOR_DISABLE_CACHE=1 pnpm exec vue-doctor .
```

For static component libraries, Doctor indexes exports and aliases before reading detailed TypeScript contracts for the component names used in the scan. A partial selection never replaces a full-library cache entry. Runtime forwarding analysis still uses the full library.

Compare `Scan finished in …s`, the target, diagnostic counts and coverage. The last command bypasses the persistent cache for this run without clearing it. It doesn't guarantee a different time: even a warm run reads inputs to check whether they changed.

Sessions reuse built-in component checks for unchanged files when component matches, library contracts, enabled rules, application and Vue version still agree. `session.getStats().componentChecks` counts cumulative file-level `hits` and `misses` for files with matched components. External rule packs still run on every scan.

CLI, Inspector, build adapters and `--changed` scans all reuse per-file analysis and versioned component-library contracts from the operating system's user cache when inputs match.

If repeat scans do not reuse work:

- Keep the path, source contents, Vue and library versions, and contract evidence unchanged. For TypeScript declarations, Doctor also validates files read by TypeScript, transitive declarations, configs and module resolution. Local or linked packages that can't be verified don't reuse persistent contracts.
- Check whether the cache survives between CI jobs and is writable. Invalid entries are discarded; if storage is unavailable, Doctor analyzes the files normally. This does not hide source read/parse failures or make invalid cache API arguments valid.
- Check what triggered the scan. Inspector browsing reads an immutable snapshot. Polling the legacy raw-report endpoint with an analysis provider, or explicitly asking for a rescan, requests analysis. Use the [Inspector](./inspector.md) when you only need to browse.

## Tune workers for a large scan

By default Doctor uses a bounded Piscina worker pool only if there are at least 512 eligible source files **and** at least 1,000,000 bytes of uncached source to analyze. A large project with little uncached work may not start a worker.

| CI setting | Default | Controls |
| --- | --- | --- |
| `VUE_DOCTOR_MAX_THREADS` | 4 | Maximum worker threads, also limited by available CPUs |
| `VUE_DOCTOR_PARALLEL_THRESHOLD` | 512 | Minimum number of eligible source files in the scan |
| `VUE_DOCTOR_PARALLEL_MIN_BYTES` | 1,000,000 | Minimum bytes of source still needing analysis |

## Reuse a session in a custom host

The build adapters and CLI Inspector already own a session. For a custom integration, create **one** session for its root and scope. Run this ES module from the project root (use a source file from your own project for `invalidate`):

```ts
import { createDoctorAnalysisSession } from '@daguanren21/vue-doctor'

const session = createDoctorAnalysisSession({ root: '.', scope: 'src' })
try {
  await session.run()
  session.invalidate('src/App.vue')
  const report = await session.run()
  console.log(report.coverage.status, session.getStats())
} finally {
  await session.close()
}
```

`invalidate()` tells the session which input changed; it doesn't edit the file or start a scan. The next `run()` checks the project again, including its configuration and contract dependencies. Concurrent requests share a run only while the same generation is in progress. Older results cannot replace newer ones, and separate callers can't mutate each other's results.

Read `getStats().lastRun` for phase timings and `getStats().source` for parse counts, cache hits and worker starts. These are operational counters, not fields in the raw report. `close()` releases the session's bounded in-memory cache and any workers it started.

## Performance regression checks

From the Vue Doctor workspace, run `pnpm bench:ci` to build and check the public fixtures, or `pnpm bench:check` after building. The checks also run in `pnpm check`. A failed check exits nonzero.

`bench/doctor-run.baseline.json` sets the session limits: cold scan ≤ 5,500 ms, refresh P50 ≤ 250 ms and P95 ≤ 300 ms, peak process RSS ≤ 1,536 MiB. The 600-component fixture measures 30 unchanged refreshes including the first, using nearest-rank percentiles. Reports must match the cold scan, and the declaration edit must match a fresh uncached serial scan. Each single-file edit must reparse exactly one file. The Vite check also limits live heap growth to 10 MiB between post-GC samples after startup and after 1,000 edits, before shutdown.

To measure a local project after building, run `VUE_DOCTOR_BENCH_ROOT=/path/to/project pnpm bench:target`. This scans `src` with a temporary cache and configuration, project ESLint and Git attribution disabled. It checks the same timing and RSS limits and compares unchanged reports. It does not edit the project or run the synthetic edit tests against it. Only aggregate measurements are printed on success. Run on an idle machine for comparable timings.
