# 报告与覆盖率

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./reports.md)

读报告先分清两件事：**代码里发现了什么问题？这次有哪些检查没能做完？** 前者看 `diagnostics`，后者看 `coverage` 和跳过记录。

## 什么时候算 clean

| 报告结果 | 如何处理 |
| --- | --- |
| 有未抑制的诊断 | 到 `primaryLocation` 查看源码，对照 `evidence` 和 `fixes` 判断改法。有诊断时也可能同时有覆盖缺口。 |
| 没有诊断，但覆盖为 `partial`、`blocked`，或有必需检查被跳过 | 应标记为**检查不完整**。沿跳过记录或覆盖问题查找缺失的文件、版本或组件接口依据。 |
| 没有诊断、覆盖为 `complete`，且没有必需检查被跳过 | **本次目标和已启用规则**检查通过。目标文件数为零，不代表检查了整个项目。 |

命令返回 `0` 只能说明没有触发配置的 [CI 失败条件](./configuration.zh-CN.md)，不一定是 clean。[Inspector](./inspector.zh-CN.md) 中筛选后没有结果，也不能替代整份报告。

## JSON 报告

将完整报告保存为文件，或把 JSON 写到标准输出供工具读取：

```bash
pnpm exec vue-doctor --json-out .vue-doctor/report.json
./node_modules/.bin/vue-doctor --json
```

CLI、构建工具集成和 JavaScript API 均使用 `DoctorReport`。按问题找字段，不必从头读完整个 JSON：

| 要回答的问题 | 看哪些字段 |
| --- | --- |
| 到底扫了哪些文件？ | `run.target` 下的 `mode`、`scopes`、`files` 区分全项目、指定范围和文件列表。`inventory` 记录依赖，`projectContext` 说明目标文件属于哪个包或应用、有哪些注册。 |
| 问题在哪里？ | `diagnostics[]` 给出 `code`、`severity`、`confidence`、`message`、证据和修改建议。`domain`、`tags`、`rulePack` 可用于分组；跨领域标签不会重复增加诊断数。 |
| 规则执行了吗？ | `checks[]` 记录内置和外部规则。`disabled`、`not-applicable` 表示未启用或不适用，不等于 `partial` 或 `unavailable`。`manual`、`runtime`、`policy-pending` 仍待验证。`skippedChecks[]` 给出跳过原因，并标明该项是否必需。 |
| 为什么覆盖不完整？ | 在 `coverage.source` 下，`discoveryIssues` 记录目标路径问题，`failedFiles` 记录文件读取或解析失败，`contextIssues` 记录导入或应用归属不明。组件库问题看 `coverage.componentLibraries[]` 中的 `problems` 和 `contractSources`。 |
| 某个领域检查到什么程度？ | `domainCoverage[]` 区分 `not-covered`、`not-reported`、`partial`、`complete`。`ruleCount` 是已注册规则数，不是通过数。检测到 Vite 版本不等于执行了 Vite 规则。 |
| 哪些规则和例外生效了？ | `ruleCatalogs` 是可序列化的规则元数据，项目 ESLint 规则即使没有诊断也可出现在这里。`rulePacks` 只描述显式启用的外部规则包。`suppressionAudit` 保存抑制指令及其命中的诊断。 |

### 定位问题、比对 ID 和查看修复建议

`primaryLocation.precision` 为 `file`、`line`、`point` 或 `range`。已有行列号从 1 开始，范围不含结束位置；没有列号就是未知，并非第 1 列。

跨次比对用 `diagnostics[].id`，不要用数组下标。这个以 `vd1:` 开头的指纹不受检出目录、Git 归属、严重度配置或排序影响。源码位置或证据变化时，ID 也可能变化。

`fixes` 只给建议（`kind: 'suggestion'`），可选的 `edits` 才是明确的文本替换。Inspector 提供预览，不会应用修改。当前报告使用 `schemaVersion: 1`；无版本字段的报告按旧版 v0 读取。不支持的未来版本会被 Inspector 拒绝。

## 契约证据来源

遇到组件接口问题，先在该库的 `contractSources` 中找**依据来自哪个文件**。Doctor 会读取包适配器、Web Types、Vetur 元数据（包括明确提及的插槽名）和 TypeScript 类型声明。有些接口只有源码能确认，此时可[开启 `ui.runtimeContracts`](./configuration.zh-CN.md)。

仅靠源码识别组件时，同名文件不能证明组件对外可用。须从包的公开导出沿静态 ESM/CommonJS 路径或支持的 webpack 入口和 source map 找到发布的源码；缺失、过期或指向包外的映射不算。支持 SFC，以及 JS、JSX、TS、TSX 中默认导出且名称可确认的组件（包括从 Vue 导入的 `defineComponent()` 包装）。读取源码不会执行 prop 默认值或 mixin 工厂。

### 为什么有时是“无法检查”，而不是“不支持”

| 用法 | 判断依据 |
| --- | --- |
| 未声明的 prop 或透传属性 | prop 列表和属性透传都能排除该名称，才报不支持。`$attrs` 只是转发：内部组件须声明或继续转发该属性，原生根元素则需已安装的 DOM 类型支持它。路径不明时默认记为覆盖不完整；需要逐处提示，可将 `component-attribute-unverified` 设为 `info`。 |
| prop 值或 `v-bind` 展开 | `count="1"` 是文本，`:count="1"` 才是数字。布尔值转换取决于构造器及其顺序；类型受限但值无法推断时不能算通过。即使 `v-bind` 展开不明，只要显式 prop 或按当前版本映射的 `v-model` 已提供所有必填项，就不影响必填检查。 |
| 缺少事件、插槽或 model 更新事件 | 只有能确认列表封闭时才报缺失；允许扩展则接受，依据不明或冲突则记为必需检查跳过。静态 `$emit` 或已确认属于 `setup` 的 emit 只证明**这一个事件名**，不能证明列表完整。Vue 2 的 `.native` 监听根 DOM，不要求存在同名组件事件。 |
| 事件参数 | 处理函数可以少接参数、改名或忽略参数。事件名已确认且处理函数不使用参数时，无须知道签名。需要参数时，只有完整签名的**每个重载**都给不够才报告不匹配；可选和剩余参数也参与判断。Vetur 中的事件名、Web Types 中没有参数列表的事件都不等于零参数。 |
| `v-model` | Vue 3 使用 `modelValue` / `update:modelValue` 或显式命名的 model；Vue 2 要有静态 `model` 选项或经验证的 `value` / `input` 默认映射。动态映射、版本未知、继承配置不可读时保留必需跳过项。不能从 Vue 2 `<template functional>` 推断有状态组件的透传或默认 model。 |

从源码识别事件时还要确认作用域和覆盖关系。局部同名的 `$emit`、被重新赋值的 emit、嵌套类的方法和已被覆盖的 watcher 不能代表组件。可追踪包内静态 `extends`、mixin，但不会把已覆盖的方法、传给未知代码的选项或继承的 `setup` 回调当作事件证明。SFC 的 `<script setup>` 优先于普通或继承的 `setup`。动态转发目标或处理函数无法确定时，仍标为未知。

## JavaScript API

集成时直接复用公开的汇总函数，不必自己重写 clean 的判断：

```ts
import { runDoctor, summarizeDoctorReport } from '@daguanren21/vue-doctor'

const report = await runDoctor()
const { isClean, diagnosticCount, requiredSkippedCheckCount } = summarizeDoctorReport(report)
console.log({ isClean, diagnosticCount, requiredSkippedCheckCount, coverage: report.coverage.status })
```

`runDoctor()` 默认扫描当前目录。用 `root` 指定项目、`scope` 限定子路径；`files` 在有效范围内再按文件筛选，支持相对根目录的路径或绝对路径。`files: []` 会生成新的零目标报告，但无效 `scope` 仍是覆盖问题。为确认应用归属，Doctor 可以读取范围外的入口，而不会把入口变成诊断目标。

直接调用 `diagnoseComponentLibraryUsageResult` 时，传入 `vueVersion`；混合版本工作区还应传入逐文件的 `vueVersions`。文件版本显式标为未知时，不会回退到根项目版本。底层调用 `analyzeComponentLibraries` 时也要提供相同的 `vueVersions`，使覆盖统计和诊断使用同一依据。
