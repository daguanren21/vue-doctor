# MCP 与 Agent

[快速上手](../../README.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./mcp.md)

## MCP 连接

Vue Doctor 通过 Devframe MCP 提供诊断能力。Agent 与 Inspector 读取同一个已完成快照，可以查看诊断和源码证据、检查覆盖率与抑制审计，并显式请求重新扫描。工具运行在 Node 端，关闭浏览器页面后仍然可用。

CLI Inspector 或 Vite 宿主已运行时，使用 Devframe connector：

```json
{
  "mcpServers": {
    "devframe": {
      "command": "npx",
      "args": ["-y", "--package=devframe", "--package=@devframes/agentic", "devframe", "connect"]
    }
  }
}
```

先调用 `devframe_connect_list-instances`，选择目标项目实例，再通过 `devframe_connect_call-tool` 传入端口、工具名和参数。独立 Inspector 会登记实例，并在 `/vue-doctor/__mcp` 提供 MCP。接入原生 Vite DevTools Hub 时，实例发现、MCP endpoint 和认证由宿主管理。自定义挂载 base 时，MCP 路径也随之变化。Connector 会自动携带所需的 `Origin` header，直接调用 HTTP 的客户端也需传入实例的 origin。

项目没有运行 Inspector 或 dev server 时，按[安装与扫描](../../README.zh-CN.md#安装与扫描)配置 `@daguanren21/vue-doctor`，再使用项目已安装的 CLI 启动独立 stdio 服务：

```json
{
  "mcpServers": {
    "vue-doctor": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/project", "exec", "vue-doctor", "mcp", "/path/to/project"]
    }
  }
}
```

`vue-doctor mcp <root>` 持有分析会话，直到 MCP 客户端断开。可添加 `--scope src` 或 `--config /path/to/vue-doctor.config.ts` 来限制扫描范围或指定配置。它不会打开浏览器；stdout 只传输 MCP 消息，运行错误写入 stderr。

先读 `vue-doctor_help` 和 `vue-doctor_get-overview`，后续查询携带返回的 `snapshotId`；快照过期时重新读取概览。MCP 实际提供以下工具名：

| 用途 | 工具 |
| --- | --- |
| 使用指引与概览 | `vue-doctor_help`、`vue-doctor_get-overview` |
| 诊断与源码 | `vue-doctor_list-findings`、`vue-doctor_get-finding`、`vue-doctor_get-source-context` |
| 覆盖与规则 | `vue-doctor_get-coverage`、`vue-doctor_list-rules` |
| 抑制审计 | `vue-doctor_list-suppressions`、`vue-doctor_get-suppression` |
| 修复验证 | `vue-doctor_rescan`、`vue-doctor_get-last-scan-diff` |

资源 `devframe://resource/vue-doctor%3Ahelp` 和 `devframe://resource/vue-doctor%3Aoverview` 提供工作流和当前概览，调用时使用 discovery 返回的 URI。列表与证据分页返回，过长内容带截断信息。筛选后零结果不代表项目干净：只有有效诊断为零且覆盖完整，才能判定 clean。

MCP 工具负责诊断，不应用源码编辑、不打开编辑器，也不把完整报告塞进 Agent 上下文。Agent 使用自己的文件工具完成已授权修改，再显式重扫。返回结果比较前后快照中的诊断和覆盖情况；并发重扫共用分析，失败保留上一次完成的快照。最近一次成功比较在重新连接后仍可查询。需要完整、可保存的产物时，使用 CLI JSON 报告。

## 在当前会话审阅 Inspector 诊断

让当前 Agent 会话通过 Devframe 连接到正在运行的 Inspector。在 Inspector 点击**配对 Agent**，把配对码发给当前会话。Codex、Claude Code、Qoder CLI、OMP 和 OpenCode 共用这套 MCP 交接方式。

1. 用配对码和 Agent 类型调用 `vue-doctor_bind-review-session`。将返回的令牌保留在当前会话。
2. 用令牌调用 `vue-doctor_wait-for-review-task`。如果会话正在等待，提交后会立即收到任务。Inspector 运行期间，未领取的任务会继续排队。领取响应丢失时，用同一个令牌再次调用即可取回正在处理的任务。
3. 用令牌、任务 ID 和诊断 ID 调用 `vue-doctor_get-review-finding`。即使 Inspector 已经复扫，该工具仍会返回提交任务时保存的证据。对于**修复**，只修改选中的诊断。对于**标记为非问题**，查看证据并在结果中写明判断依据。修改规则或抑制配置需要另行授权。
4. 用任务 ID、令牌和结果调用 `vue-doctor_complete-review-task`。Doctor 会复扫修复任务，Inspector 随任务和报告变化更新。

配对和队列属于当前 Inspector 进程。重启后需要重新配对。独立的 `vue-doctor mcp` 使用单独的报告会话，审阅任务需要连接到正在运行的 Inspector。

## 安装 Agent Skill

在消费项目中安装 `@daguanren21/vue-doctor` 后，把其内置 skill 安装到本地 coding agents：

```bash
pnpm exec vue-doctor install
pnpm exec vue-doctor install --agent claude-code --agent cursor
pnpm exec vue-doctor install --agent qoder
pnpm exec vue-doctor install --agent pi
pnpm exec vue-doctor install --all-agents
pnpm exec vue-doctor install agents
```

Qoder CLI 使用 `--agent qoder`。OMP 在项目根目录运行 `--agent pi`，将 skill 写入 `.agents/skills`。启用项目 Agents provider 后，OMP 会读取该目录。参见 [OMP 的 skill 来源](https://github.com/can1357/oh-my-pi/blob/main/docs/skills.md#source-toggles-and-filtering)。

命令会把内置 `vue-doctor` skill 复制到各 agent 的 skills 目录，方便改完代码后按统一流程排查 Vue Doctor 诊断。
