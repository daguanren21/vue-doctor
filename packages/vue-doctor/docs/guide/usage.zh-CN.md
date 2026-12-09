# CLI 与构建工具集成

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./usage.md)

要在终端查看结果、保存报告或让 CI 决定是否通过，用 CLI。想在平时启动项目或构建时看到诊断，用项目对应的构建插件。两种方式都不会自动改源码。

## CLI

按[安装与扫描](./quickstart.zh-CN.md#安装与扫描)在项目内安装 Vue Doctor，然后在项目根目录运行。示例使用 pnpm；npm 项目把 `pnpm exec vue-doctor` 换成 `npx vue-doctor` 即可。

```bash
pnpm exec vue-doctor
```

终端会显示检查的项目、各严重级别的诊断数量和覆盖情况。Doctor 会从项目中识别 Vue、Vite、Nuxt 和组件库，不需要单独的清单文件。要换项目，传入目录；要保留项目根目录、只查其中一部分，使用 `--scope`：

```bash
pnpm exec vue-doctor ../my-vue-app
pnpm exec vue-doctor --scope src/features/account
```

交互终端会提示扫描开始并显示耗时。超过 10 条诊断时，摘要按严重程度和规则分组，错误排在前面；最多显示 8 组，每组 2 个位置。总数和退出状态仍按完整报告计算。即使没有诊断，也应查看 `Coverage`。

### 选择输出方式

| 想得到什么 | 运行 |
| --- | --- |
| 全部诊断、证据和修复建议 | `pnpm exec vue-doctor --verbose` |
| 可浏览的 [Inspector](./inspector.zh-CN.md) | `pnpm exec vue-doctor --inspect`，按 `Ctrl+C` 退出 |
| 不打印摘要，直接保存[完整报告](./reports.zh-CN.md) | `pnpm exec vue-doctor --json-out doctor-report.json` |
| 只向 stdout 输出 JSON，传给其他程序 | `./node_modules/.bin/vue-doctor --json` |

通过管道传 JSON 时直接用本地可执行文件，避免包管理器把进度信息写入 stdout。`--json --inspect` 会把 Inspector 地址写到 stderr。使用 `--json-out` 时，交互终端会提示文件保存位置。

如果团队习惯用项目脚本，可以在 `package.json` 中添加：

```json
{
  "scripts": {
    "doctor": "vue-doctor"
  }
}
```

之后运行 `pnpm run doctor` 即可。需要在 CI 中阻止不符合要求的改动时，见[配置与 CI](./configuration.zh-CN.md)。

## 构建工具

**在项目内**安装 `@daguanren21/vue-doctor`，让构建配置能导入插件；只装全局 CLI 不够。按现有构建工具选入口，保留原来的插件。

### Vite

把 `vueDoctor()` 加进 `vite.config.ts`。以已经在用 `@vitejs/plugin-vue` 的 Vue 3 项目为例：

```ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { vueDoctor } from '@daguanren21/vue-doctor/vite'

export default defineConfig({
  plugins: [vue(), vueDoctor()]
})
```

正常启动 Vite 开发服务器。诊断会作为警告输出，不会阻断构建。装有 Vite DevTools 时，在其工作区打开 Doctor；没有宿主时，访问开发服务器上的 `/vue-doctor/`。原始报告地址为 `/vue-doctor/api/report.json`。只想保留警告、不需要 Inspector，可改用 `vueDoctor({ inspector: false })`。

### webpack 与 Rspack

在现有配置的 `plugins` 数组里追加对应插件。webpack 项目使用：

```ts
import vueDoctor from '@daguanren21/vue-doctor/webpack'

export default {
  plugins: [vueDoctor()]
}
```

Rspack 项目使用：

```ts
import vueDoctor from '@daguanren21/vue-doctor/rspack'

export default {
  plugins: [vueDoctor()]
}
```

以 `development` 模式启动项目，即可在编译警告中看到诊断。这两种开发服务器都不会挂载 Vite 专用的 Inspector 中间件。

### Rollup、Rolldown 与 esbuild

分别从 `@daguanren21/vue-doctor/rollup`、`@daguanren21/vue-doctor/rolldown` 或 `@daguanren21/vue-doctor/esbuild` 导入默认插件。以 Rollup 配置为例：

```ts
import vueDoctor from '@daguanren21/vue-doctor/rollup'

export default {
  input: 'src/main.js',
  plugins: [vueDoctor()]
}
```

Rolldown 项目改用 `/rolldown` 入口；esbuild 项目把 `/esbuild` 插件加入 `build()` 配置的 `plugins` 数组。运行项目原来的构建命令即可。这三种工具默认在构建时运行 Doctor，诊断以非阻塞警告输出，不向应用注入模块。

### 选择扫描时机

Vite、webpack 和 Rspack 默认使用 `run: 'serve'`，即只在开发阶段运行。只查生产构建用 `'build'`，两种模式都查用 `'both'`。例如，构建时只检查一个功能目录：

```ts
vueDoctor({
  run: 'build',
  scope: 'src/features/account',
  config: {
    rules: {
      'component-prop-type-mismatch': 'error'
    }
  }
})
```

六种插件使用同一套分析。要让 CI 因诊断或覆盖不完整而失败，请使用 [CLI 的 CI 配置](./configuration.zh-CN.md)，不要依赖构建警告。

只有需要 [`unplugin`](https://github.com/unjs/unplugin) 的完整多宿主 API 时才选 `/unplugin`。在严格 TypeScript 项目中，该入口可能要求安装其他宿主的可选类型。单一构建工具的专用入口、独立 CLI、根 API 和规则编写入口都没有这项要求。
