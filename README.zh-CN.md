# <img src="https://raw.githubusercontent.com/daguanren21/vue-doctor/main/packages/inspector-ui/design/logo/badge.svg" width="32" height="32" alt=""> Vue Doctor

[使用文档](https://daguanren21.github.io/vue-doctor/zh-CN/docs/) · [快速上手](./docs/guide/quickstart.zh-CN.md) · [npm](https://www.npmjs.com/package/@daguanren21/vue-doctor) · [English](./README.md)

Vue Doctor 按项目实际安装的 Vue 版本和组件库检查代码，支持 Vue 2.7 和 Vue 3。发现问题时，它会指出具体哪一行有问题，以及为什么提示。

## 能发现什么问题？

- **当前版本不支持的 API。** 同样是 `useTemplateRef()`，Vue 3.5 可以用，Vue 2.7 不可以。Doctor 按每个应用自己安装的版本判断。
- **组件少传了必填参数。** 如果组件库把某个 prop 声明为必填，但模板里没有传，Inspector 会把组件定义和漏传的那行代码放在一起。

已有的 Linter 可以继续用。Doctor 补充的是这些需要结合项目依赖才能判断的问题，也会说明哪些地方没查到，避免把「没报错」误当成「都查过了」。

## 安装与扫描

使用 Node.js 26，在**要检查的 Vue 项目**里运行：

```sh
npm install --save-dev @daguanren21/vue-doctor
npx vue-doctor
```

- **查看问题：** `npx vue-doctor --inspect` 打开本地 [Inspector](./docs/guide/inspector.zh-CN.md)。点一条诊断看对应源码；有修复建议时，也会一起显示。
- **在 CI 中把关：** `npx vue-doctor --fail-on error --fail-on-incomplete-coverage` 会在发现错误或扫描不完整时让任务失败。[CI 配置](./docs/guide/configuration.zh-CN.md)
- **接入 Agent：** `npx vue-doctor mcp .` 启动本地 MCP 服务，让 Agent 读取报告，改完代码后再扫描。[MCP 接入指南](./docs/guide/mcp.zh-CN.md)

[接入 Vite](./docs/guide/usage.zh-CN.md)、[导出 JSON 报告](./docs/guide/reports.zh-CN.md)和[编写自定义规则](./docs/guide/custom-rules.zh-CN.md)见对应指南。

## 从源码运行

克隆本仓库后，使用 Node.js 26.12.1 和 pnpm 12.15.0，在**仓库根目录**运行：

```sh
pnpm install --frozen-lockfile
pnpm build
node packages/vue-doctor/dist/cli.mjs ../my-vue-app --inspect
```

把 `../my-vue-app` 换成要检查的 Vue 项目路径。如果只想看文档，安装依赖后运行 `pnpm docs:dev`，打开终端输出的网址即可，不需要先构建 CLI。
