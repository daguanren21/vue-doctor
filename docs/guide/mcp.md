# MCP and agents

[Quick start](../../README.md) · [Guide](./README.md) · [简体中文](./mcp.zh-CN.md)

## MCP connection

Vue Doctor exposes diagnostics through Devframe MCP. An agent reads the same completed snapshot as the Inspector, inspects findings and source evidence, reviews coverage and suppression audit, and explicitly requests another scan. These tools run in Node and remain available when the browser page is closed.

For a running CLI Inspector or Vite host, use the Devframe connector:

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

Call `devframe_connect_list-instances`, select the project's instance, then use `devframe_connect_call-tool` with its port, tool name and arguments. Independent Inspector hosts publish their instance and serve MCP at `/vue-doctor/__mcp`. In a native Vite DevTools hub, discovery, the MCP endpoint and authentication belong to that host. A custom mount base also changes the MCP path. The connector supplies the required `Origin` header; direct HTTP clients must send the instance's origin too.

For a project without a running Inspector or dev server, install `@daguanren21/vue-doctor` using [Install and scan](../../README.md#install-and-scan), then launch the project's installed CLI as a headless stdio server:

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

`vue-doctor mcp <root>` owns its analysis session until the MCP client disconnects. Add `--scope src` or `--config /path/to/vue-doctor.config.ts` to constrain the scan or select its configuration. It does not open a browser; stdout carries only MCP messages and operational errors go to stderr.

Start with `vue-doctor_help` and `vue-doctor_get-overview`. Keep the returned `snapshotId` for subsequent queries; if it becomes stale, read the overview again. The tool names advertised by MCP are:

| Purpose | Tools |
| --- | --- |
| Orientation | `vue-doctor_help`, `vue-doctor_get-overview` |
| Diagnostics and source | `vue-doctor_list-findings`, `vue-doctor_get-finding`, `vue-doctor_get-source-context` |
| Coverage and policy | `vue-doctor_get-coverage`, `vue-doctor_list-rules` |
| Suppression audit | `vue-doctor_list-suppressions`, `vue-doctor_get-suppression` |
| Verification | `vue-doctor_rescan`, `vue-doctor_get-last-scan-diff` |

Resources `devframe://resource/vue-doctor%3Ahelp` and `devframe://resource/vue-doctor%3Aoverview` provide the workflow and current summary. Use the resource URIs returned by discovery. Lists and evidence are paginated, and long content includes truncation metadata. Empty filtered results do not imply a clean project: zero active findings require complete coverage before the result can be called clean.

The MCP tools inspect diagnostics; they do not apply edits, open an editor, or export the complete report into the agent's context. The agent makes an authorized source change with its own file tools, then explicitly rescans. The result compares the previous and new snapshots, including finding changes and coverage. Concurrent rescans share work, and a failed scan retains the last completed snapshot. The latest successful comparison remains queryable after reconnecting. Use the CLI JSON report when a complete, durable artifact is needed.

## Review Inspector findings in the current session

Connect the current Agent session to the same running Inspector through Devframe. Choose **Pair Agent** in Inspector and give its code to that Agent session. Codex, Claude Code, Qoder CLI, OMP, and OpenCode use the same MCP workflow.

1. Call `vue-doctor_bind-review-session` with the pairing code and Agent kind. Keep the returned token in that session.
2. Call `vue-doctor_wait-for-review-task` with the token. A waiting call receives the next batch as soon as you submit it. A queued batch remains available for the paired session while Inspector runs. If a claim response is lost, call the same tool with the same token to recover the running task.
3. Read the selected findings with `vue-doctor_get-review-finding`, passing the token, task ID, and finding ID. The tool reads the evidence captured at submission, even if the Inspector report has since been rescanned. For **Fix**, change only the selected findings. For **Mark as non-issue**, inspect the evidence and record the review reason in your result. Rule or suppression changes need their own authorization.
4. Call `vue-doctor_complete-review-task` with the task ID, token, and result. Doctor checks Fix batches with a fresh scan. Inspector updates as the task and report change.

The queue and pairing belong to the running Inspector. After restarting Inspector, pair the session again. Headless `vue-doctor mcp` has a separate report store, so connect through the live Inspector for review.

## Install the agent skill

With `@daguanren21/vue-doctor` installed in the consuming project, install its bundled skill into local coding agents:

```bash
pnpm exec vue-doctor install
pnpm exec vue-doctor install --agent claude-code --agent cursor
pnpm exec vue-doctor install --agent qoder
pnpm exec vue-doctor install --agent pi
pnpm exec vue-doctor install --all-agents
pnpm exec vue-doctor install agents
```

Use `--agent qoder` for Qoder CLI. For OMP, run `--agent pi` from the project root to copy the skill into `.agents/skills`. OMP reads that directory when its project Agents provider is enabled. See [OMP skill sources](https://github.com/can1357/oh-my-pi/blob/main/docs/skills.md#source-toggles-and-filtering).

This copies the bundled `vue-doctor` skill into each agent skills directory so agents can triage Vue Doctor findings consistently after code changes.
