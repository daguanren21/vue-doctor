# 规则与 Vue 版本支持

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./rules.md)

先确认出问题的文件实际用哪个 Vue 版本，再查规则。这样可以分清：这是当前运行时不支持的 API，还是可以按需采纳的迁移建议？

## 确认消费包的 Vue 版本

在要检查的项目中运行：

```bash
pnpm exec vue-doctor --json-out doctor-report.json
pnpm exec vue-doctor rules list vue
pnpm exec vue-doctor rules explain vue-prefer-use-template-ref
```

报告中的 `inventory.vue.installedVersion` 是根项目解析到的版本。工作区可以同时有 Vue 2 和 Vue 3；在 `projectContext.packages[]` 中找到目标文件所属的包，看**这个包**的 `inventory.vue.installedVersion`。依赖可以安装在父目录，但 `dependencies` 或 `peerDependencies` 中的版本范围不能代替实际安装版本。

| 运行时 | 有哪些检查差异 |
| --- | --- |
| Vue 2.7 | `.sync`、`.native` 和过滤器是合法语法。响应式观察和只读对象的限制、异步 `setup()`、异步组件按 2.7 的行为判断。 |
| Vue 3 | 按 Vue 3 的应用、setup 上下文和只读 computed 语义检查。`v-memo` 需要 3.2+。 |
| Vue 3.4+ | `watch` 支持 `once`；一对 model prop 和 `update:*` 事件可以改为 `defineModel()`。 |
| Vue 3.5+ | 支持数值 `deep`、暂停和恢复 watcher/作用域、`onWatcherCleanup()`、`useId()`、`useTemplateRef()` 和 `app.onUnmount()`。 |
| Vue 2.7 之前或不支持的主版本 | 标为 `unsupported`，不套用最新版 Vue 的行为。 |
| 无法解析安装版本 | 标为 `unknown`。不依赖版本的检查仍可执行；依赖版本的检查不会猜测。 |

兼容性问题是“当前版本不能这样用”；迁移建议则不等于原代码有错。例如，Vue 3.5 中，`const input = ref(null)` 配合 `<input ref="input">` 仍可用。若从 `vue` 导入 `useTemplateRef`，改为 `const input = useTemplateRef('input')`，工具可根据明确的模板引用名推断元素类型。见 [Vue 模板引用](https://cn.vuejs.org/guide/essentials/template-refs.html#accessing-the-refs)。

## 选择要运行的规则

Doctor 检查 Vue API 的版本兼容性、响应式状态、侦听器、生命周期和已安装组件库的接口。项目原有的语法与风格约束仍交给 `eslint-plugin-vue`；与其重叠的 Doctor 规则通常需要显式开启。例如在 `doctor.config.json` 中只开启两条迁移建议：

```json
{
  "rules": {
    "vue-prefer-define-model": "info",
    "vue-prefer-use-template-ref": "info"
  }
}
```

`rules list` 显示的是已注册规则，不是通过检查的列表。`rules explain <code>` 解释问题和改法。要区分“没有运行”和“运行后没有发现问题”，看[报告中的执行记录](./reports.zh-CN.md)。

| 检查对象 | 值得关注的写法 |
| --- | --- |
| 侦听器 | `watch(state.count, ...)` 传入的是快照，应写 `watch(() => state.count, ...)`。检查过期异步任务的清理、`watchEffect` 在 `await` 后读取依赖、侦听器修改自身来源，以及可以改用 `computed()` 的派生状态。 |
| 响应式状态 | 修改 `shallowRef` 内层值需要替换 `.value` 或调用 `triggerRef()`。避免重新赋值导致 `reactive()` 的代理失效，检查浅层或只读状态的写入、`toRefs()` 的入参、长期持有的 `toRaw()` 结果和 `customRef` 的用法。 |
| 生命周期和作用域 | SSR 的 setup 路径不要直接使用浏览器 API。独立的 `effectScope()` 需要停止，停止后不能再次运行。模板引用名要匹配，并由 Vue 写入引用值。 |
| 已安装的组件库 | 对照实际版本检查 prop、事件及其参数、插槽、`v-model` 和属性透传。包中证据不足时先看[覆盖情况](./reports.zh-CN.md)，不要仅凭“无法确认”改业务代码。 |

Doctor 识别来自 `vue` 的实际导入，包括别名和命名空间。局部同名变量不算 Vue API；自动导入的裸名称需要集成方提供依据。编译宏只在未被同名变量遮蔽的 `<script setup>` 中识别。

## 可选的 Vue 3 检查

以下规则参考了社区的 [Vue AI Skills](https://github.com/vuejs-ai/skills)，无需安装 skill。在 `rules` 中给需要的规则指定严重度即可；Vue 2 或版本不明的文件不会按这些 Vue 3 规则判错。

| 规则 | 何时报告 |
| --- | --- |
| `vue-computed-async-getter` | Vue 的 `computed()` 使用内联异步 getter。 |
| `vue-computed-source-mutation` | getter 直接写入外部响应式状态，或对已知源数组原地排序、反转。不包括 getter 局部状态、数组副本、setter 和延后执行的回调；不推断辅助函数、别名或类内部的间接副作用。 |
| `vue-event-passive-prevent` | 原生 HTML/SVG 监听器同时使用 `.passive` 和 `.prevent`。不包括自定义或动态组件以及 VNode 钩子。 |
| `vue-memo-invalid-dependencies` | Vue 3.2+ 的 `v-memo` 收到的是标量字面量或对象，而非数组。`[]` 合法；无法确定的表达式不判错。 |
| `vue-transition-group-mode` | 静态 `TransitionGroup` 传入了已知的非空 `mode`，但该属性不能控制列表过渡顺序。 |

这组检查不要求改用 TypeScript 或组合式 API，也不禁止 Vue 3.4+ 的 computed getter 读取上一次的值。具体语义见 Vue 文档：[计算属性的副作用](https://cn.vuejs.org/guide/essentials/computed.html#getters-should-be-side-effect-free)、[事件修饰符](https://cn.vuejs.org/guide/essentials/event-handling.html#event-modifiers)、[`v-memo`](https://cn.vuejs.org/api/built-in-directives.html#v-memo)、[`TransitionGroup`](https://cn.vuejs.org/guide/built-ins/transition-group.html#differences-from-transition)。

## ESLint 与 Doctor 的规则分工

项目预设、插件参数和按文件生效的规则继续写在 `eslint.config.*`。只想运行独立的 ESLint 核心规则时，选择 `eslint.mode: 'builtin'` 并显式启用 `eslint/no-debugger`、`eslint/eqeqeq` 等编号。模式选择见[项目 ESLint 配置](./configuration.zh-CN.md#项目-eslint)。内置规则和现有 ESLint 规则都不合适时，再[编写自定义规则](./custom-rules.zh-CN.md)。
