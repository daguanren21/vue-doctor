# 性能与分析会话

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./performance.md)

## 第二次扫描为什么还慢？

在已经安装 Vue Doctor 的项目中打开交互终端，依次运行下面三条命令。比较时不要改文件、配置或扫描范围：

```sh
pnpm exec vue-doctor .
pnpm exec vue-doctor .
VUE_DOCTOR_DISABLE_CACHE=1 pnpm exec vue-doctor .
```

静态分析组件库时，Doctor 先索引导出名和别名，再按本次扫描使用的组件名读取详细 TypeScript 契约。按需提取的结果不会覆盖全量缓存。启用运行时属性转发分析时仍读取完整组件库。

先确认三次的目标、诊断数量和覆盖情况一致，再比较 `Scan finished in …s` 的耗时。第三次只对本次运行禁用持久缓存，不会清空缓存。即使命中，也要读取输入、判断是否变化，不保证重复扫描一定更快。

文件未变且组件匹配、组件库契约、启用的规则、所属应用和 Vue 版本仍一致时，会话会复用内置组件检查结果。`session.getStats().componentChecks` 按文件累计命中次数 `hits` 和重新检查次数 `misses`，只统计有匹配组件的文件。外部规则包仍在每轮扫描时执行。

CLI、Inspector、构建插件和 `--changed` 扫描共用系统用户缓存。输入一致时，之前的单文件分析结果和对应版本的组件库契约都可以复用。

如果每次都像第一次一样慢，先排查：

- **输入是否真的没变？** 文件位置、源码内容、Vue 和组件库版本、契约证据都会影响复用。对于类型声明，Doctor 还会核对 TypeScript 实际读取的文件、间接引用的声明、配置和模块解析结果。无法验证的本地包或链接包不会复用持久契约缓存。
- **CI 是否保留了可写缓存？** 缓存损坏会重新分析，目录不可用或不可写也不会阻断检查。这不影响报错规则：源码读取或解析失败仍会记录到报告，传给缓存 API 的参数非法仍会报错。
- **是谁发起了新扫描？** 浏览 Inspector 只读取不可变快照。显式复扫会启动分析；如果提供了分析函数，轮询旧版原始报告接口也会刷新报告。只是想查看诊断时，用 [Inspector](./inspector.zh-CN.md) 即可。

## 大项目为什么没有启用并行？

默认需要同时满足两个条件：扫描目标中有至少 512 个可参与源码分析的文件，且未命中的源码合计至少 1,000,000 字节。项目很大但未缓存的代码很少时，不一定会启动 Piscina 工作线程。

| CI 环境变量 | 默认值 | 控制什么 |
| --- | --- | --- |
| `VUE_DOCTOR_MAX_THREADS` | 4 | 工作线程上限，实际数量还受可用 CPU 限制 |
| `VUE_DOCTOR_PARALLEL_THRESHOLD` | 512 | 扫描目标中可参与源码分析的最少文件数 |
| `VUE_DOCTOR_PARALLEL_MIN_BYTES` | 1,000,000 | 仍需分析的源码最少字节数 |

## 自定义宿主如何复用扫描？

构建插件和 CLI Inspector 已经管理各自的会话。如果是自己编写集成，同一项目和范围只需创建一个会话。从项目根目录运行以下 ES 模块，`invalidate` 中的路径换成项目里的源码文件：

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

`invalidate()` 只通知会话哪些输入有变化，不会改文件，也不会立即扫描。下次 `run()` 才重新检查项目，同时加载配置、核对契约依赖。同一轮扫描尚未结束时，并发请求会共用这次分析；输入变化后，旧结果不会覆盖新结果。不同调用方拿到的结果不会互相污染。

耗时看 `getStats().lastRun` 中的各阶段时间；解析次数、缓存命中和工作线程池启动次数看 `getStats().source`。这些统计不写入原始报告。宿主退出前调用 `close()`，释放有容量限制的内存缓存和已启动的工作线程。

## 性能回归检查

在 Vue Doctor 工作区执行 `pnpm bench:ci` 构建并检查公开测试项目；已构建时可直接执行 `pnpm bench:check`。`pnpm check` 也会运行这些检查。超标或校验失败时，命令以非零状态退出。

`bench/doctor-run.baseline.json` 定义会话门槛：冷扫描 ≤ 5,500 ms，刷新 P50 ≤ 250 ms、P95 ≤ 300 ms，进程峰值 RSS ≤ 1,536 MiB。600 个组件的测试项目连续刷新 30 次（含首刷），按最近秩法计算分位数。未修改时的报告必须与冷扫描一致；修改声明后的结果必须与禁用缓存的全新串行扫描一致。每次单文件编辑只能重新解析一个文件。Vite 测试还会比较启动后和第 1,000 次编辑后、关闭会话前的强制 GC 存活堆，增长不得超过 10 MiB。

构建后执行 `VUE_DOCTOR_BENCH_ROOT=/path/to/project pnpm bench:target` 可在本地检查真实项目。命令使用临时配置和缓存扫描 `src`，禁用项目 ESLint 和 Git 归因，校验相同的时间、RSS 门槛及未修改报告的一致性。不会修改项目，也不会在真实项目上执行编辑测试。成功时只输出汇总指标。建议在机器空闲时测量。
