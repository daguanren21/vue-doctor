# 编写自定义 AST 规则

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./custom-rules.md)

现有规则覆盖不了项目约束时，再编写自定义规则。下面用一条很小的 `var` 检查走通流程：找到语法节点、报告位置、在项目中启用，最后验证改动前后的结果。如果业务需求只是禁用 `var`，直接用现成的 ESLint 规则即可。

## 定义并导出规则包

准备一个已安装 `@daguanren21/vue-doctor` 的项目，使用受支持的 Node 版本（`^22.18.0 || >=24.11.0`）。在项目根目录创建 `doctor-rules.ts`，不需要另装解析器：

```ts
import { defineRule, defineRules, oxcRule } from '@daguanren21/vue-doctor/rules'

export const teamRules = defineRules({
  name: 'team',
  rules: {
    'no-var': defineRule({
      meta: {
        title: '使用块级作用域声明',
        description: '用 let 或 const 代替 var。',
        domain: 'conventions',
        defaultSeverity: 'warning'
      },
      check: oxcRule({
        create(context) {
          return {
            VariableDeclaration(node) {
              if (node.kind === 'var') {
                context.report({ node, message: '请使用 let 或 const。' })
              }
            }
          }
        }
      })
    })
  }
})
```

`defineRules` 用包名和规则名组成完整编号 `team/no-var`。将命中的 `node` 传给 `context.report`，报告才会指向对应的声明；即使把声明放在 Vue 内联脚本中，也能定位到原文件。

## 导入并注册规则包

在同一目录创建 `doctor.config.ts`。仅导入模块并不会启用规则包，还要把它放入 `rulePacks`。这里顺便将规则的默认警告提升为错误：

```ts
import { defineDoctorConfig } from '@daguanren21/vue-doctor'
import { teamRules } from './doctor-rules.ts'

export default defineDoctorConfig({
  rulePacks: [teamRules],
  rules: { 'team/no-var': 'error' }
})
```

配置和规则包**都会执行代码**，只加载可信来源。JSON 配置不能导入规则函数。通过 JavaScript API 传入的 `rulePacks` 会替换配置文件里的整个列表；传 `[]` 会禁用外部规则包。

## 验证报错、修复和无法解析三种结果

在临时项目的 `src/rule-demo.ts` 中写入：

```ts
var attempts = 0
export { attempts }
```

```bash
pnpm exec vue-doctor rules explain team/no-var
pnpm exec vue-doctor --scope src/rule-demo.ts --json-out rule-demo-report.json
```

1. `rules explain` 应能找到刚注册的规则。打开 `rule-demo-report.json`，在 `diagnostics` 中找 `code` 为 `team/no-var` 的项：严重度应是 `error`，`primaryLocation` 应指向第 1 行。
2. 将 `var` 改为 `const`，重新扫描。这条诊断应当消失，`checks` 中对应的状态仍应为 `checked`。这才能区分“改对了”和“没启用规则”。
3. 要验证解析失败的情况，可在临时文件里试写 `const = 0`。`team/no-var` 应产生原因是 `parse-failed` 的必需跳过记录，而不是通过。其他规则仍可能报告各自的问题。

自定义规则同样支持[严重度门禁和局部抑制](./configuration.zh-CN.md)。要判断整个项目本次是否检查通过，还应看[完整报告](./reports.zh-CN.md)。

## 选择解析器或规则引擎

| 规则需要什么 | 选择哪种接口 |
| --- | --- |
| JS、TS、JSX、TSX 或 Vue 内联脚本的语法节点 | `@daguanren21/vue-doctor/rules` 的 `oxcRule`。访问器按 `VariableDeclaration`、`VariableDeclaration:exit` 等节点名编写，具体匹配条件写在回调里。不支持任意 ESLint 选择器。 |
| Babel 插件或词法作用域 | 同一入口的 `babelRule`。回调接收 Babel `NodePath`，可用 `path.scope.getBinding(name)` 查询绑定，按需声明 `requires: { scope: true }`、配置 `parserOptions.plugins`。SFC 的每个脚本块各有作用域。 |
| [ESLint 选择器](https://eslint.org/docs/latest/extend/selectors)、注释、作用域或 Vue 模板解析服务 | `@daguanren21/vue-doctor/rules-eslint` 的 `estreeRule` 接受原生 ESLint RuleModule，可直接写 `VariableDeclaration[kind="var"]` 这样的选择器。规则可能共享解析上下文，只读 AST，不要修改它。 |
| 已有 ESLint 规则或项目类型信息 | 使用 `@daguanren21/vue-doctor/rules-eslint` 的 `eslintRule({ module, options, typed: true })`。类型检查需要消费项目的 `tsconfig.json` 或 `jsconfig.json` 覆盖目标文件；纯语法 RuleModule 可省略 `typed`。 |
| 模块图、文件原始字节或其他解析器 | 使用 `@daguanren21/vue-doctor/rules` 的 `defineRuleEngine` 和 `engineRule`，再用 `defineRules` 注册。 |

Oxc 和 Babel 都可用 `context.text(node)` 读取脚本块原文，用 `context.location(node)` 将 UTF-16 偏移映射到原文件（行列从 1 开始）。两种 AST 的节点结构不同；修改节点不会写回文件，也不会传到其他规则。要检查模板表达式，请用 Vue 模板解析服务，而非脚本访问器。

### 声明所需的输入和能力

脚本检查可请求 `syntax`、`scope`、`types`。Oxc 提供语法树，Babel 还提供词法作用域，两者都不提供 TypeScript 项目类型检查器。可用 `meta.requires` 声明需要哪些源码块或 Vue 版本信息；脚本适配器无法确认组件归属或组件库接口。输入缺失、外部脚本块、语言不支持、解析失败或回调报错都会留下必需跳过记录，不会换解析器重试。

`defineRules` 会记录脚本检查的执行情况。自己实现引擎或 `DoctorRulePack.run` 时，每条已启用规则都要返回一条 `checks` 记录；抛出异常、缺少记录或返回无效结果都不能算覆盖完整。声明为 `manual`、`runtime` 或 `policy-pending` 的项不能靠一次 AST 遍历验收。

## 跨项目共享规则包

从自建包的公开入口导出规则包，在消费项目的配置中导入。将兼容版本的 `@daguanren21/vue-doctor` 声明为 peer dependency，只用其公开的 `/rules` 或 `/rules-eslint` 入口，不依赖工作区内部源码路径。Doctor 不下载规则包，消费项目须能自行解析该包。

私有策略放在单独的私有包或公开仓库之外。如果本地文件必须放在检出目录，规则模块**和**私有配置都应保持未跟踪，并在本地忽略。忽略已跟踪文件并不会清除历史，也不会将它从已发布的包中移除。
