# 快速上手

[文档索引](./README.zh-CN.md) · [English](./quickstart.md)

在已有的 Vue 2.7 或 Vue 3 项目中操作，先装好该项目的依赖。推荐 Node.js 26（支持 `^22.18.0 || >=24.11.0`），不用启动开发服务器。

## 安装与扫描

```sh
npm install --save-dev @daguanren21/vue-doctor
npx vue-doctor
```

终端会列出发现的问题，并说明扫描是否完整。想看具体代码，运行 `npx vue-doctor --inspect`，在浏览器里点开一条诊断。使用期间保持终端运行，按 `Ctrl+C` 退出。

## 跟着修一条警告

想复现首页演示里的列表警告，可以在 Doctor 配置的 `rules` 中开启下面这条规则。没有配置文件时，在示例项目根目录新建 `doctor.config.json`：

```json
{ "rules": { "vue-template-v-for-key": "warning" } }
```

在示例项目里新建 `src/OrbitList.vue`：

```vue
<script setup>
const orbits = [{ id: 'luna' }, { id: 'atlas' }]
</script>

<template>
  <ul>
    <li v-for="orbit in orbits">{{ orbit.id }}</li>
  </ul>
</template>
```

运行 `npx vue-doctor --scope src/OrbitList.vue`。`vue-template-v-for-key` 会指出第 7 行的 `<li>` 没有稳定的 key。用每条数据自己的 `id` 补上：

```vue
<li v-for="orbit in orbits" :key="orbit.id">{{ orbit.id }}</li>
```

再运行一次相同的命令，**这条警告**应当消失。如果扫描不完整或受阻，不能据此判断整个项目没有问题；[查看报告](./reports.zh-CN.md)可确认哪些内容查过了。

## 接下来做什么

- [在 Inspector 看诊断和源码](./inspector.zh-CN.md)。
- [让 CI 在发现错误或漏扫时失败](./configuration.zh-CN.md)。
- [把选中的诊断交给 Agent](./mcp.zh-CN.md)。
