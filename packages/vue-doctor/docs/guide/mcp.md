# MCP and agents

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./mcp.zh-CN.md)

## MCP connection

Use a **live connection** for the report or review queue in a running Inspector. Use **standalone stdio** for an independent scan. For instructions without a connection, [install the local skill](#install-the-agent-skill).

Before connecting, approve the project root and the data the client may read. Source access is not permission to edit files.

### Connect to a running Inspector

Keep the CLI Inspector or Vite host running. Add the Devframe connector to the MCP client's configuration:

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

Call `devframe_connect_list-instances` with `{}` and match the project **root**. Then call `devframe_connect_call-tool` with its `port`, `tool: "vue-doctor_get-overview"` and `args: {}`. Expect the project you see in Inspector and its `snapshotId`.

If the instance is missing, check the host process; don't select a different project. Doctor's tools run in Node, so closing a browser tab doesn't stop them.

An independent Inspector advertises `/vue-doctor/__mcp` by default. A custom mount base changes that path. Native Vite DevTools manages its own discovery, endpoint and authentication. Direct HTTP clients must send the instance's `Origin`; the connector supplies it for you.

### Scan a project without Inspector

[Install Vue Doctor in the project](./quickstart.md#install-and-scan). The example below uses pnpm to launch the project's CLI. Replace both `/path/to/project` entries with the same absolute path:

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

On connection, `vue-doctor mcp <root>` scans once. Call `vue-doctor_get-overview` with `{}`: expect this project's counts, coverage status and `snapshotId`. No browser opens. This process has its own report store, not the live Inspector's queue.

To limit diagnostics or select a config, add `"--scope", "src"` or `"--config", "/path/to/vue-doctor.config.ts"` to `args`. Stdout is reserved for MCP messages, errors go to stderr, and the session ends on disconnect.

### Read a finding and check a change

1. Discover tools and read `vue-doctor_help`. Use the `snapshotId` from the overview with `vue-doctor_list-findings`. If a row matches, pass its `id` and that same `snapshotId` to `vue-doctor_get-finding` and `vue-doctor_get-source-context`.
2. Check coverage and skipped checks. No matches for a filter is not a clean scan. Lists and evidence are paged; use the returned counts and truncation metadata rather than assuming one response is complete.
3. For an **explicitly authorized** change, use your editor or the Agent's file tools. Doctor's MCP tools do not write source or open editors. Call `vue-doctor_rescan` with the current `snapshotId` to compare findings and coverage. On `stale-snapshot`, get a fresh overview before repeating the query.

| To investigate further | Tools |
| --- | --- |
| Skipped checks and rule status | `vue-doctor_get-coverage`, `vue-doctor_list-rules` |
| Suppression audit | `vue-doctor_list-suppressions`, `vue-doctor_get-suppression` |
| Recover the last successful rescan comparison in this session | `vue-doctor_get-last-scan-diff` |

A failed rescan keeps the last completed snapshot; it doesn't verify the change. Starting a new stdio server does not restore comparison history. To save the full unfiltered [JSON report](./reports.md) instead of a paginated tool response, run `pnpm exec vue-doctor . --json-out doctor-report.json` in the project. This also works without MCP.

## Review Inspector findings in the current session

Pair **the current Agent session** with the live Inspector, not with a separate stdio scan. In Inspector choose **Pair Agent** and give the one-time code only to the session that should receive your work. Supported Agent kinds are Codex (`codex`), Claude Code (`claude-code`), Qoder CLI (`qoder`), OMP (`omp`) and OpenCode (`opencode`).

| When | What the paired session does |
| --- | --- |
| Given the code | Call `vue-doctor_bind-review-session` with `code` and `agent`. Keep the returned token private to this session. |
| Ready to receive work | Call `vue-doctor_wait-for-review-task` with `token`. Only a batch [submitted by the user in Inspector](./inspector.md#send-selected-findings-to-your-agent) is work to act on. If a claim response is lost, use the same token to recover the running task. |
| Task claimed | For each selected ID, call `vue-doctor_get-review-finding` with `token`, `taskId` and `findingId`. It returns evidence captured at submission even if the project has since been rescanned. |
| Work finished | Call `vue-doctor_complete-review-task` with `token`, the task's `id` and a short `result`. Doctor verifies fix batches with a fresh scan; Inspector shows the outcome. |

A **Fix** batch authorizes work on the selected findings only. For **Mark as non-issue**, explain the evidence without editing source. Neither action authorizes changing rules or suppressions. The host holds queued work while the snapshot and pairing remain valid; after an Inspector restart, pair again.

## Install the agent skill

The optional local skill gives your Agent review instructions, not a connection or project access. From the project containing Vue Doctor, list the supported agents, then install for the ones you use:

```bash
pnpm exec vue-doctor install agents
pnpm exec vue-doctor install --agent claude-code --agent cursor
```

The installer prints the destination for each copy of `SKILL.md` and its references. Load the skill in that agent. For automatic selection use `pnpm exec vue-doctor install`; `--all-agents` selects all detected agents. Select Qoder CLI with `--agent qoder`. For OMP, run `pnpm exec vue-doctor install --agent pi` from the project root to write `.agents/skills`, then enable the [project Agents provider](https://github.com/can1357/oh-my-pi/blob/main/docs/skills.md#source-toggles-and-filtering).

You can review CLI reports with the skill alone, or use MCP without the skill.

## Protocol compatibility

- **Direct stdio or standalone Inspector:** With Devframe 1.4.0, [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) supports per-request metadata and `server/discover`. A legacy `initialize` handshake selects `2025-11-25`. Use `resources/list`, then `resources/read` with the advertised URI: `devframe://resource/vue-doctor%3Ahelp` or `devframe://resource/vue-doctor%3Aoverview`.
- **`devframe connect`:** The gateway uses the legacy handshake and forwards tools, not resource reads. Use a client with legacy fallback, and use the help and overview **tools**.
- **Skills:** Vue Doctor does not advertise the optional [Skills over MCP extension](https://github.com/modelcontextprotocol/ext-skills) (`io.modelcontextprotocol/skills`, Beta; SEP-2640 is Final). Those resources are not remote skills; don't call `skills/list` or `skills/get`. Use the local installer above.
