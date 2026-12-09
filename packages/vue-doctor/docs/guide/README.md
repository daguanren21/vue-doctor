# Overview

[Quick start](./quickstart.md) · [简体中文](./README.zh-CN.md)

Vue Doctor checks Vue code against the versions installed in the app that owns the file. For example, `useTemplateRef()` works in Vue 3.5 but not in Vue 2.7. A shared repository can contain both; the version at the repository root does not settle which API each app can call.

The same applies to component libraries. If a template omits a required prop, Inspector shows where the installed library declares it and the line in your component that uses it. If the declaration can't be found, Doctor reports a gap instead of guessing.

## Where it fits

Keep ESLint or Oxlint for code rules and Stylelint for styles. A skill such as `vue-best-practices` can help an agent choose a fix. Doctor supplies the installed version, the source location and a scan you can repeat after the edit.

## Start with your task

| I want to… | Start here |
| --- | --- |
| Run my first scan and fix one warning | [Quick start](./quickstart.md) |
| Find the code behind a warning | [Inspector](./inspector.md) |
| Check a pull request | [Configuration and CI](./configuration.md) |
| Give an agent a specific finding | [MCP and agents](./mcp.md) |
