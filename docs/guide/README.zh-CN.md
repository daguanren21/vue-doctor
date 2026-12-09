# 简介

[快速上手](./quickstart.zh-CN.md) · [English](./README.md)

Vue Doctor 按源码所在应用实际安装的版本检查 Vue 代码。例如，同一个仓库里，Vue 3.5 应用可以使用 `useTemplateRef()`，Vue 2.7 应用却不行。只看仓库根目录的版本，判断不了两个应用各自能用哪些 API。

组件库也一样。模板少传必填 prop 时，Inspector 会同时指出组件库在哪里声明了它、你的代码在哪一行使用了这个组件。找不到声明时，Doctor 会说明没查到，不把猜测当成错误。

## 已经有 Linter 和 Skill 呢？

ESLint、Oxlint 继续检查代码规则，Stylelint 继续检查样式。`vue-best-practices` 这样的 Skill 可以指导 Agent 怎么改；Doctor 提供项目实际使用的版本、对应的源码行，以及改完后可以重复运行的检查。

## 按任务开始

| 你想做什么 | 从这里开始 |
| --- | --- |
| 第一次扫描，跟着修一条警告 | [快速上手](./quickstart.zh-CN.md) |
| 找到触发警告的代码 | [Inspector](./inspector.zh-CN.md) |
| 在合并前检查改动 | [配置与 CI](./configuration.zh-CN.md) |
| 让 Agent 处理选中的问题 | [MCP 与 Agent](./mcp.zh-CN.md) |
