# Inspector

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./inspector.zh-CN.md)

## Start the Inspector

From a Vue project with [Vue Doctor installed](./quickstart.md#install-and-scan), run:

```bash
npx vue-doctor --inspect
```

The CLI scans the project, opens the report in your default browser and prints a local URL. Keep the terminal running; `Ctrl+C` stops the Inspector. You don't need Vite or an application dev server.

1. In **Findings**, select a finding with a file location. Read the rule code and evidence: which line triggered the finding, and what does the rule expect?
2. Read the source around the reported file and line **inside Inspector**. The finding belongs to the scan; the snippet reads the file on disk, so it can differ after an edit.
3. To leave Inspector and edit the file, use the external-editor action for VS Code, Cursor or WebStorm. It opens that location in the selected editor. If it doesn't launch, check that the editor's shell command is available.

Suggestions and edit previews do not change files. If the list is empty, check coverage before deciding there's nothing to fix.

## Views and rescanning

All four views read the same immutable snapshot of a completed scan. Use them to answer different questions:

| View | What to look for |
| --- | --- |
| Findings | Find the rule and source evidence for a diagnostic. Results and evidence load on demand. |
| Coverage | Check what was scanned and what was skipped or blocked, even when the current filters match nothing. |
| Rules | Search by rule or execution status. A checked rule with zero findings is different from one that was disabled or couldn't run. |
| Audit | Review applied, unused and invalid local suppressions, their reasons and the findings they hid. |

Searching, filtering and paging do not start a scan. After editing source, choose **Run again**. If the scan fails, the previous completed report stays available; it does not verify your edit. **Export JSON** saves the full report for the current snapshot, not just the visible findings.

### Search, filters, and keyboard

- Search the whole report, 100 findings per page. Filter by severity, domain, confidence, rule, package or rule pack, or include optional suggestions. Open **Filters** when the left rail is collapsed.
- On wide screens the list and reader sit side by side. On a phone, open a finding and go back without losing your place or filters.
- Outside a text field, press `/` to focus search. Use Up/Down in the findings and rule lists. Rule lists also accept Home/End; detail tabs use Left/Right and Home/End.
- Switch language or theme in the header. The theme follows your system until you choose one. Icons are bundled locally.

## Send selected findings to your Agent

1. Choose **Add to Agent review** for the findings you want to share (up to 100). Open the review and check the list. Selecting a row or adding it to review sends nothing.
2. [Pair the Agent session working on this project](./mcp.md#review-inspector-findings-in-the-current-session). Only the tab that issued the code can replace or cancel it. While pairing is pending, no tab can submit work. If you close or reload that tab, wait for the unused code to expire (up to five minutes), then pair again.
3. Submit **Fix with Agent** to authorize work on those findings, or **Mark as non-issue** to request a review without changing source. You can include a note. Pairing alone authorizes neither action.

**Check the outcome.** After the Agent reports a fix, Doctor rescans. **Fixed** means complete coverage, the same files and rules were checked, and the selected rule/file pairs are gone without suppression. Missing or partial rule counts cannot prove that a particular file passed; the task stays **Needs review**. A new snapshot also retires unclaimed tasks for the old one.

A non-issue mark belongs to this Inspector session; it doesn't suppress the diagnostic or change CI. **Review history** keeps the latest 50 completed tasks and lets you undo a mark. Across rescans, marks follow unique matches; ambiguous matches are flagged for review.

## Host integrations

The [Vite adapter](./usage.md#build-tools) registers Doctor with a native Vite DevTools host when one is available. Otherwise the dev server serves the workspace at `/vue-doctor/`. The CLI Inspector also works in Vue CLI projects; integrations can open a saved report with `startInspectorServer({ report })` without installing Vite. A report-only host has no analysis provider to rescan the project.

Inspector routes belong to the host, not your application or production bundle. The legacy `/vue-doctor/api/report.json` endpoint returns the raw report; fetching it with an analysis provider refreshes the report. Don't poll it to browse a snapshot. Legacy report, snippet and editor endpoints accept same-origin loopback requests only. On remote hosts, use the authenticated Doctor workspace.

## Git attribution

For a tracked line, source evidence can include the latest Git blame author, commit, author date and commit summary. Use it to find someone familiar with the code. Author email is not included. Missing history, untracked files and Git failures don't block the scan.

Set `gitAttribution: false` in [Doctor configuration](./configuration.md) to keep author names and commit summaries out of new reports, including CI artifacts.
