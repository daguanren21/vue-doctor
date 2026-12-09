# 配置与 CI

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./configuration.md)

规则的严重度决定问题在报告里怎么显示；CI 的失败条件决定扫描命令何时返回非零。两者可以分开设置。

## 设置规则严重度和 CI 失败条件

在项目根目录新建 `doctor.config.json`：

```json
{
  "scope": "src",
  "rules": {
    "component-prop-type-mismatch": "error",
    "vue-prefer-use-template-ref": "info"
  },
  "failOn": "error",
  "failOnIncompleteCoverage": true
}
```

运行 `pnpm exec vue-doctor`。按这份配置，prop 类型不符会失败，只有模板引用的迁移建议则不会。如果有必需的检查没能完成，即使一条诊断都没有，覆盖不完整也会让命令失败。

| 配置项 | 作用 |
| --- | --- |
| `rules[code]` | 用 `error`、`warning`、`info` 启用已注册的规则并指定严重度，用 `off` 关闭。拼错规则编号会报配置错误，即使值是 `off`。可用编号见[规则目录](./rules.zh-CN.md)。 |
| `failOn` / `--fail-on` | 未抑制的诊断达到指定级别就失败。例如 `warning` 包含警告和错误，`info` 包含所有级别。默认 `never`。 |
| `failOnIncompleteCoverage` / `--fail-on-incomplete-coverage` | 覆盖状态为 `partial` 或 `blocked` 时失败。默认关闭。见[如何解读报告](./reports.zh-CN.md)。 |

不设失败条件时，命令退出码为 `0` 不代表没有问题；配置错误或运行失败仍会返回非零。只想在这次扫描中提高要求，可以运行：

```bash
pnpm exec vue-doctor --fail-on warning --fail-on-incomplete-coverage
```

### 项目配置

`--config ./path/to/config.json` 直接指定 Doctor 配置。没有该参数时，按以下顺序在项目根目录查找，以第一个匹配项为准：

1. `doctor.config.*`，后缀依次为 `.ts`、`.mts`、`.js`、`.mjs`、`.cjs`、`.json`。
2. `vue-doctor.config.*`，后缀顺序同上。
3. `package.json` 的 `vueDoctor` 字段；没有该字段时读取 `vue-doctor`。

需要从代码导出配置时，可用 `defineDoctorConfig(...)`。只加载可信模块：配置及其本地导入会在每次运行时同步加载，不支持顶层 `await`。异步分析放到[规则包的 `run()`](./custom-rules.zh-CN.md) 中。只查版本用 `pnpm exec vue-doctor --version`（或 `-v`），不会加载配置。

## 在拉取请求中运行

先把 `@daguanren21/vue-doctor` 加入开发依赖，提交 `package.json` 和锁文件，让 CI 安装与本地一致的 CLI。然后生成并提交工作流：

```bash
pnpm exec vue-doctor ci install
```

生成的 `.github/workflows/vue-doctor.yml` 只运行项目安装的命令，不临时下载 CLI。PR 检查与目标分支分叉后的变更；推送至 `main` 或 `master` 则扫描配置范围内的全部目标。默认遇到错误诊断**或**覆盖不完整就失败。已有工作流不会被覆盖；要改为警告也失败并替换文件，用 `pnpm exec vue-doctor ci install --fail-on warning --force`。

### 变更文件扫描

```bash
pnpm exec vue-doctor --changed
pnpm exec vue-doctor --changed --changed-base origin/main...HEAD --scope src
```

本地 `--changed` 通常检查工作区变更，包括未跟踪文件。若只想看已提交的分支变更，用已拉取的基准引用加 `...HEAD`。在 monorepo 中不会扫到其他消费项目：目标是当前项目、有效 `scope` 和变更文件三者的交集；命令行 `--scope` 优先于配置。

范围有效但没有变更时，JSON 和 Inspector 仍会得到本次的新报告。范围不存在或不可读则属于覆盖问题，原因在 `coverage.source.discoveryIssues`。

## 项目 ESLint

发现 [`eslint.config.*` 扁平配置](https://eslint.org/docs/latest/use/configure/configuration-files) 后，Doctor 默认用项目自己的 ESLint 加载预设、插件、解析器、processor、忽略项和逐文件规则。通过 `eslint.mode` 选择：

| 模式 | 适用场景 |
| --- | --- |
| `auto`（默认） | 有项目配置就复用；没有时可按需启用内置 ESLint 核心规则。 |
| `project` | 必须使用项目配置；消费项目需能解析 ESLint 9 或更高版本。 |
| `builtin` | 不依赖项目 ESLint 配置；显式开启需要的核心规则，如 `"rules": { "eslint/no-debugger": "error" }`。 |
| `off` | 关闭通用 ESLint 接入，不关闭 Doctor 自带的 Vue 检查。 |

例如，`"eslint": { "mode": "project", "configFile": "./eslint.config.mjs" }` 指定要加载的 ESLint 配置。`eslint.configFile` 仅适用于 `auto`、`project`，可用绝对路径或相对项目根目录的路径。命令行 `--config` 指定的是 **Doctor** 配置。限定扫描范围时也支持 ESLint 9 的目录查找和 ESLint 10 的逐文件查找。

- **规则编号：**保留项目别名，再加 `eslint/` 前缀。例如 `vue/no-mutating-props` 在 Doctor 中是 `eslint/vue/no-mutating-props`。默认保留 ESLint 给出的严重度和位置；Doctor 可覆盖严重度，规则选项和文件匹配仍在 ESLint 中调整。
- **文件范围：**ESLint 忽略项不影响 Doctor 的 Vue 检查。项目配置可匹配无扩展名文件，也支持 processor 生成的虚拟文件。即使 Doctor 无法解析某个 SFC，项目 ESLint 仍可用自己的解析器检查可读源码。
- **排错：**找不到项目 ESLint、配置无效、插件或加载器无法加载时，扫描停止，不会退回内置规则。请满足项目 ESLint 及插件的 Node 版本要求，TS 配置还需对应的加载器。单文件读取、解析或类型分析失败则记为覆盖不完整。

## 接入已安装的组件库

默认只分析通过组件导入或全局插件注册发现的库，不遍历所有依赖。用 `ui.libraries` 可指定消费项目能解析的包，不要求它是顶层依赖。例如项目的 `@ui` 实际指向 Element Plus：

```ts
import { defineDoctorConfig } from '@daguanren21/vue-doctor'

export default defineDoctorConfig({
  ui: {
    libraries: [{ package: 'element-plus', aliases: ['@ui'] }],
    runtimeContracts: true
  }
})
```

没有别名时，写 `libraries: ['element-plus']` 即可。只分析清单中的库可设 `autoDetect: false`。默认读取已发布的元数据和类型声明；开启 `runtimeContracts` 后，还会从包内源码补充信息。见[组件契约的证据来源](./reports.zh-CN.md#契约证据来源)。

### 项目别名与应用归属

找不到全局组件时，先检查当前文件如何连接到注册它的应用。`ui.libraries[].aliases` 说明**组件库**对应哪些导入名，不替代应用自身的路径配置。

- **路径别名：**在消费包的 `tsconfig.json` 中声明 [`compilerOptions.paths`](https://www.typescriptlang.org/tsconfig/paths.html)；没有 tsconfig 才读 `jsconfig.json`。支持本地 JSONC `extends`、按声明位置解析的映射以及按顺序尝试的多个目标。先精确匹配，再选最长前缀，等长按声明顺序。Doctor 不假设 `@ = src`，不执行构建配置，也不把仅类型导入、声明文件映射或越出包边界的别名和符号链接当成运行时依赖。
- **全局注册：**Vue 3 插件只属于安装它的应用。Vue 2 需要沿入口或路由等同步导入路径，将构造器注册关联到对应根实例。懒加载和条件安装不能证明组件全局可用。未接入应用的文件应显式导入并局部注册组件，或补上实际使用的应用导入路径。
- **[Vite glob 导入](https://cn.vite.dev/guide/features.html#glob-import)：**相对路径、根路径、单一目标别名、静态数组和排除模式可用于确认模块是否可达，不会扩大诊断范围。只有 `{ eager: true }` 表示同步导入；仅用 `Object.keys(import.meta.glob(...))` 取文件名不会导入模块。动态参数、资源查询、有歧义的别名或通配符后还需规范化的路径不能用来确认归属。展开范围不含依赖目录、嵌套包或越界符号链接。

**Vue 内置组件：**确认当前包使用 Vue 3 后，`Transition`、`TransitionGroup`、`KeepAlive`、`Teleport`、`Suspense` 不按组件库组件检查。通过别名导入时，模板必须能访问该绑定。在选项式 API 中应注册具体成员（如 `components: { Group: Runtime.TransitionGroup }`），而非整个命名空间。静态 `is="vue:..."` 按实际指向的标签判断；未知全局组件、不支持的 Vue 子路径或无法确认的 Vue 包不享受这项豁免。

## 局部抑制与审计

确有例外时，在脚本、模板/HTML 或 CSS 类注释中写明具体规则和理由：

```ts
// vue-doctor-disable-next-line vue-shallow-ref-nested-mutation -- 后续会调用 triggerRef 通知订阅方
state.value.count++
```

要抑制注释所在行，用 `vue-doctor-disable-line`。多行注释的 `disable-next-line` 指向结束符的下一行。字符串里的指令、通配符和整文件禁用均不生效。

命中后，诊断不再参与严重度判断，但规则执行记录和覆盖状态不变。Inspector 的审计页和报告的 `suppressionAudit` 会保留原始诊断、ID、位置和理由；无效、未知或未命中的指令也可在这里排查。
