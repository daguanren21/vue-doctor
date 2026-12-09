# MCP 与 Agent

[快速上手](./quickstart.zh-CN.md) · [文档索引](./README.zh-CN.md) · [English](./mcp.md)

## MCP 连接

要看浏览器里那份报告、领取 Inspector 里的任务，选**连接正在运行的 Inspector**。只想独立扫描项目，选 **stdio 服务**。仅需要操作指引时，可以[安装本地 Skill](#安装-agent-skill)。

连接前先在 MCP 客户端确认项目根目录和允许读取的数据；能读源码不代表可以修改。

### 连接正在运行的 Inspector

保持 CLI Inspector 或 Vite 宿主运行，把 Devframe 连接器加入 MCP 客户端配置：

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

用 `{}` 调用 `devframe_connect_list-instances`，按**项目根目录**选实例。再调用 `devframe_connect_call-tool`：`port` 填该实例的端口，`tool` 填 `"vue-doctor_get-overview"`，`args` 填 `{}`。返回的概览应与 Inspector 对应，并带有 `snapshotId`。

找不到目标时，先确认宿主还在运行，不要改连别的项目。诊断工具在 Node 进程中运行，关闭浏览器标签页不会停止服务。

独立 Inspector 默认公布 `/vue-doctor/__mcp`；自定义挂载路径后，端点也会变化。原生 Vite DevTools 自己负责实例发现、端点和认证。直连 HTTP 时，客户端须发送与实例地址匹配的 `Origin` 请求头；通过连接器时会自动携带。

### 不启动 Inspector，独立扫描项目

按[安装与扫描](./quickstart.zh-CN.md#安装与扫描)在项目中安装 Vue Doctor。下面的客户端配置用 pnpm 启动项目里的 CLI。将两处 `/path/to/project` 换成同一个项目的绝对路径：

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

连接时，`vue-doctor mcp <root>` 会先扫描一次。用 `{}` 调用 `vue-doctor_get-overview`，应拿到该项目的诊断数量、覆盖状态和 `snapshotId`。服务不打开浏览器，它有自己的报告，不会连到 Inspector 的任务队列。

只查子目录时，在 `args` 末尾加 `"--scope", "src"`；要指定配置则加 `"--config", "/path/to/vue-doctor.config.ts"`。stdout 只传 MCP 消息，错误写到 stderr，客户端断开后会话结束。

### 看一条诊断，复查一次改动

1. 发现工具后先读 `vue-doctor_help`。用概览里的 `snapshotId` 调用 `vue-doctor_list-findings`。选中一条后，把它的 `id` 和同一个 `snapshotId` 传给 `vue-doctor_get-finding`、`vue-doctor_get-source-context`，分别看证据和源码。
2. 检查覆盖范围和被跳过的检查。筛选后为空不等于整个项目没有问题。列表和证据会分页，长内容可能截断；根据实际返回条数继续翻页，不要把第一页当成全部结果。
3. **只有得到明确授权后**，才用编辑器或 Agent 自己的文件工具改源码。Doctor 的 MCP 工具不会写源码，也不会启动编辑器。改完用当前 `snapshotId` 调用 `vue-doctor_rescan`，对比诊断和覆盖情况。若返回 `stale-snapshot`，先刷新概览，再重新查询。

| 接下来要查什么 | 工具 |
| --- | --- |
| 检查缺口与规则状态 | `vue-doctor_get-coverage`、`vue-doctor_list-rules` |
| 被抑制的诊断 | `vue-doctor_list-suppressions`、`vue-doctor_get-suppression` |
| 本次会话最近一次成功复扫的对比结果 | `vue-doctor_get-last-scan-diff` |

复扫失败后仍可看上一次完成的快照，但不能据此确认改动有效。另起一个 stdio 进程不会继承对比记录。想留存不受筛选、分页影响的[完整 JSON 报告](./reports.zh-CN.md)，在项目里运行 `pnpm exec vue-doctor . --json-out doctor-report.json`。没有 MCP 也能这样审阅。

## 在当前会话审阅 Inspector 诊断

让**当前 Agent 会话**连接正在运行的 Inspector，不要另开独立扫描。在 Inspector 点**配对 Agent**，只把一次性配对码发给准备接收任务的会话。支持的 `agent` 值分别是 Codex 的 `codex`、Claude Code 的 `claude-code`、Qoder CLI 的 `qoder`、OMP 的 `omp` 和 OpenCode 的 `opencode`。

| 时机 | 当前 Agent 会话的操作 |
| --- | --- |
| 收到配对码 | 用 `code` 和 `agent` 调用 `vue-doctor_bind-review-session`。返回的令牌只留在本会话。 |
| 准备领取任务 | 用 `token` 调用 `vue-doctor_wait-for-review-task`。只处理用户[在 Inspector 核对并提交](./inspector.zh-CN.md#把选中的诊断交给-agent)的批次。若领取响应丢失，用同一令牌可取回正在处理的任务。 |
| 读所选诊断 | 对每条诊断，用 `token`、`taskId` 和 `findingId` 调用 `vue-doctor_get-review-finding`。即使已经复扫，读到的仍是提交任务时的证据。 |
| 提交结论 | 用 `token`、任务的 `id` 和简短的 `result` 调用 `vue-doctor_complete-review-task`。修复批次会触发复扫，结果显示在 Inspector 中。 |

**修复**只授权处理选中的诊断；**标记为非问题**只需根据证据说明理由，不改源码。两者都不授权修改规则或抑制配置。只要快照和配对仍有效，未领取的任务就会留在宿主队列里；Inspector 重启后须重新配对。

## 安装 Agent Skill

本地 Skill 只提供审阅指引，不会建立连接，也不授予项目访问权限。在已安装 Vue Doctor 的项目中，先列出支持的 Agent，再选择安装目标：

```bash
pnpm exec vue-doctor install agents
pnpm exec vue-doctor install --agent claude-code --agent cursor
```

安装命令会复制 `SKILL.md` 和参考文件，并打印安装位置，再到相应 Agent 里加载即可。不指定目标时用 `pnpm exec vue-doctor install` 自动选择；`--all-agents` 表示安装到检测到的所有 Agent。Qoder CLI 用 `--agent qoder`。OMP 用户在项目根目录运行 `pnpm exec vue-doctor install --agent pi`，文件会写入 `.agents/skills`，再启用[项目 Agents provider](https://github.com/can1357/oh-my-pi/blob/main/docs/skills.md#source-toggles-and-filtering)。

只装 Skill 也能按指引审阅 CLI 报告；反过来，不装 Skill 也能调用 MCP 工具。

## 协议兼容性

- **直连 stdio 或独立 Inspector：** Devframe 1.4.0 支持 [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)，请求携带元数据，能力可通过 `server/discover` 发现。旧式 `initialize` 握手会选用 `2025-11-25`。可先用 `resources/list`，再把返回的 `devframe://resource/vue-doctor%3Ahelp` 或 `devframe://resource/vue-doctor%3Aoverview` 交给 `resources/read`。
- **通过 `devframe connect`：** 网关使用旧握手，只转发工具调用，不转发资源读取。请选择支持旧握手的客户端，用帮助和概览**工具**读取对应信息。
- **Skill：** Vue Doctor 未声明可选的 [Skills over MCP 扩展](https://github.com/modelcontextprotocol/ext-skills)（`io.modelcontextprotocol/skills`，Beta；SEP-2640 已定稿）。上述资源不是远程 Skill，不要调用 `skills/list` 或 `skills/get`；需要操作指引时用本地安装命令。
