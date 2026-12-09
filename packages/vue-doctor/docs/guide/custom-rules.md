# Custom AST rules

[Quick start](./quickstart.md) · [Guide](./README.md) · [简体中文](./custom-rules.zh-CN.md)

Write a rule when the project needs a check that existing rules don't provide. This example uses a small `var` check so you can see the full workflow: report a node, register the rule and confirm it stops reporting after the fix. For an actual ban on `var`, an existing ESLint rule is sufficient.

## Define and export a pack

Use a project with `@daguanren21/vue-doctor` installed and a supported Node version (`^22.18.0 || >=24.11.0`). Create `doctor-rules.ts` at the root; no separate parser install is needed:

```ts
import { defineRule, defineRules, oxcRule } from '@daguanren21/vue-doctor/rules'

export const teamRules = defineRules({
  name: 'team',
  rules: {
    'no-var': defineRule({
      meta: {
        title: 'Use block-scoped declarations',
        description: 'Choose let or const instead of var.',
        domain: 'conventions',
        defaultSeverity: 'warning'
      },
      check: oxcRule({
        create(context) {
          return {
            VariableDeclaration(node) {
              if (node.kind === 'var') {
                context.report({ node, message: 'Use let or const.' })
              }
            }
          }
        }
      })
    })
  }
})
```

`defineRules` joins the pack name and rule key to form `team/no-var`. Pass the matching node to `context.report` so the finding points to the declaration, including when it appears in an inline Vue script.

## Import and register the pack

Create `doctor.config.ts` next to the module. Register the pack in `rulePacks`; importing it alone doesn't enable it. Here the project promotes its default warning to an error:

```ts
import { defineDoctorConfig } from '@daguanren21/vue-doctor'
import { teamRules } from './doctor-rules.ts'

export default defineDoctorConfig({
  rulePacks: [teamRules],
  rules: { 'team/no-var': 'error' }
})
```

Only load config and rule packs you trust: **they execute code**. JSON config cannot import rule functions. With the JavaScript API, an inline `rulePacks` list replaces the file-configured list; `[]` disables external packs.

## Test the rule before and after a fix

Create `src/rule-demo.ts` in a scratch project:

```ts
var attempts = 0
export { attempts }
```

```bash
pnpm exec vue-doctor rules explain team/no-var
pnpm exec vue-doctor --scope src/rule-demo.ts --json-out rule-demo-report.json
```

1. `rules explain` should find the rule rather than report an unknown code. In `rule-demo-report.json`, look for `diagnostics[].code` equal to `team/no-var`, `severity: "error"` and a `primaryLocation` pointing to line 1.
2. Replace `var` with `const` and rerun the scan. The `team/no-var` diagnostic should disappear, but its entry in `checks` should still say `checked`. That distinguishes a fix from a disabled rule.
3. To test the failure path, try `const = 0` in the scratch file. Look for a required `parse-failed` skip for `team/no-var`, not a pass. Other rules can have their own findings or skips.

Custom findings use the same [severity gates and local suppressions](./configuration.md) as built-ins. Read the [whole report](./reports.md) before calling the run clean.

## Choose a parser or engine

| Your rule needs… | Use |
| --- | --- |
| JS, TS, JSX, TSX or inline Vue script syntax | `oxcRule` from `@daguanren21/vue-doctor/rules`. Use node names such as `VariableDeclaration` or `VariableDeclaration:exit` for visitors; test conditions inside the callback. Arbitrary ESLint selectors aren't supported. |
| Babel plugins or lexical bindings | `babelRule` from the same entry. Callbacks receive Babel `NodePath`; use `path.scope.getBinding(name)`, `requires: { scope: true }` and `parserOptions.plugins` as needed. Each SFC script block has its own scope. |
| [ESLint selectors](https://eslint.org/docs/latest/extend/selectors), comments, scope or Vue template parser services | `estreeRule` from `@daguanren21/vue-doctor/rules-eslint`. It accepts a native ESLint RuleModule; selectors like `VariableDeclaration[kind="var"]` go in its visitor. Treat the AST as read-only: rules can share a parser context. |
| An existing ESLint rule or real project types | `eslintRule({ module, options, typed: true })` from `@daguanren21/vue-doctor/rules-eslint` for type-aware checks. The target must be covered by a consumer `tsconfig.json` or `jsconfig.json`. Omit `typed` for a syntax-only RuleModule. |
| A graph, original file bytes or another parser | `defineRuleEngine` and `engineRule` from `@daguanren21/vue-doctor/rules`; register the resulting check with `defineRules`. |

With Oxc or Babel, `context.text(node)` reads the original block text and `context.location(node)` maps UTF-16 offsets to one-based positions in the full file. They use different AST shapes; neither edits project files or shares a rule's AST mutations with other rules. Use Vue template parser services for template expressions rather than a script visitor.

### Declare what the rule needs

Script checks can request `syntax`, `scope` or `types`. Oxc supplies syntax; Babel supplies syntax and lexical scope. Neither supplies a TypeScript project checker. `meta.requires` can declare source-block or Vue-version requirements; script adapters cannot establish component ownership or library contracts. Missing inputs, external or unsupported script blocks, parser errors and callback failures leave required skips rather than switching parsers.

`defineRules` records script-check execution for you. A custom engine or direct `DoctorRulePack.run` implementation must return a `checks` record for each enabled rule; exceptions, missing records and invalid results leave coverage incomplete. Static traversal cannot complete verification marked `manual`, `runtime` or `policy-pending`.

## Share a pack

Export the pack from your own package's public entry and import it in the consuming config. Declare a compatible `@daguanren21/vue-doctor` peer dependency and use its documented `/rules` or `/rules-eslint` export, not workspace source paths. Doctor does not download rule packs: the consumer must already be able to resolve yours.

Keep private policies in a private package or outside the public checkout. If you keep local files in a checkout, leave **both** the rule module and private config untracked and locally ignored. Ignoring a tracked file does not remove it from history or from a published package.
