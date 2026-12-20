# 性能与分析会话

[快速上手](../../README.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./performance.md)

至少有 512 个源码文件且未缓存源码达到 1 MB 时，Doctor Run 会使用有界 Piscina worker pool 并行解析。每个文件的分析结果和带版本的组件 contract 会写入操作系统用户缓存；后续 CLI、Inspector、构建工具和 `--changed` 运行会直接复用未变化文件。缓存 key 包含源码内容、文件路径、Vue 版本、package 版本与 contract evidence 内容。声明缓存还会验证 TypeScript 实际读取的文件、传递声明、配置和模块解析 probe；输入变化后重新分析。无法可靠验证的本地包或链接包跳过持久契约缓存，不同调用方拿到的结果相互隔离。

静态分析组件库时，Doctor 先索引导出名和别名，再按本次扫描使用的组件名读取详细 TypeScript 契约。按需提取的结果不会覆盖全量缓存。启用运行时属性转发分析时仍读取完整组件库。

缓存存储是可选优化。无效缓存事实会被丢弃并重新分析；缓存位置不可用或不可写不会阻止源码分析。源码读取和解析失败仍会进入报告，非法缓存 API 参数仍然报错。

设置 `VUE_DOCTOR_DISABLE_CACHE=1` 可绕过磁盘缓存。高级 CI 调优可使用 `VUE_DOCTOR_MAX_THREADS`、`VUE_DOCTOR_PARALLEL_THRESHOLD` 和 `VUE_DOCTOR_PARALLEL_MIN_BYTES`；默认最多 4 个 worker、512 个文件，并要求至少 1 MB 未缓存源码才启动 worker。较小的批次使用更少的线程，空闲线程会自动释放。

构建 adapter 和 CLI Inspector 各自持有分析会话。同一代的并发请求共享正在运行的分析，文件变化进入新一代；较早的响应不会覆盖较新的 Inspector 结果。会话复用有容量限制、按内容指纹索引的源码事实和惰性 worker pool，并在宿主关闭时释放。每次显式重新扫描都会加载配置并验证契约依赖。

文件未变且组件匹配、组件库契约、启用的规则、所属应用和 Vue 版本仍一致时，会话会复用内置组件检查结果。`session.getStats().componentChecks` 按文件累计命中次数 `hits` 和重新检查次数 `misses`，只统计有匹配组件的文件。外部规则包仍在每轮扫描时执行。

自定义宿主可使用相同生命周期：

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

运行计时和缓存计数通过 `getStats()` 获取，不写入报告。

## 性能回归检查

在 Vue Doctor 工作区执行 `pnpm bench:ci` 构建并检查公开测试项目；已构建时可直接执行 `pnpm bench:check`。`pnpm check` 也会运行这些检查。超标或校验失败时，命令以非零状态退出。

`bench/doctor-run.baseline.json` 定义会话门槛：冷扫描 ≤ 5,500 ms，刷新 P50 ≤ 250 ms、P95 ≤ 300 ms，进程峰值 RSS ≤ 1,536 MiB。600 个组件的测试项目连续刷新 30 次（含首刷），按最近秩法计算分位数。未修改时的报告必须与冷扫描一致；修改声明后的结果必须与禁用缓存的全新串行扫描一致。每次单文件编辑只能重新解析一个文件。Vite 测试还会比较启动后和第 1,000 次编辑后、关闭会话前的强制 GC 存活堆，增长不得超过 10 MiB。

构建后执行 `VUE_DOCTOR_BENCH_ROOT=/path/to/project pnpm bench:target` 可在本地检查真实项目。命令使用临时配置和缓存扫描 `src`，禁用项目 ESLint 和 Git 归因，校验相同的时间、RSS 门槛及未修改报告的一致性。不会修改项目，也不会在真实项目上执行编辑测试。成功时只输出汇总指标。建议在机器空闲时测量。
