import { componentLibraryRuleDefinitions } from '@daguanren21/vue-doctor-rule-pack-component-library/rules'
import { vueRuleDefinitions } from '@daguanren21/vue-doctor-rule-pack-vue/rules'
import { eslintRulePack } from '@daguanren21/vue-doctor-rule-pack-eslint'
import {
  type DiagnoseComponentLibraryUsageOptions
} from '@daguanren21/vue-doctor-rule-pack-component-library'
import {
  isDoctorRuleEnabled,
  type Diagnostic,
  type DoctorRuleDefinition,
  type DoctorRulePack,
  type DoctorRuleCatalog
} from '@daguanren21/vue-doctor-core'
import { createBuiltinDoctorChecks, type CreateBuiltinDoctorChecksOptions } from './builtin-checks.js'
import type { RuleExecutionResult } from './rule-packs.js'
import { checkComponents, type ComponentCheckCache } from './component-checks.js'

/** Built-in diagnostics and executors. Inspector UI is separate. */
export function createBuiltinRuleComposition(): { catalogs: DoctorRuleCatalog[]; packs: DoctorRulePack[] } {
  return {
    catalogs: [
      { name: 'vue', rules: vueRuleDefinitions },
      { name: 'component-library', rules: componentLibraryRuleDefinitions },
      { name: eslintRulePack.name, rules: eslintRulePack.rules }
    ],
    packs: [eslintRulePack]
  }
}

/** Vue diagnostics already ran in the source workers; consume their evidence without re-parsing. */
export function runAnalysisRules(
  options: DiagnoseComponentLibraryUsageOptions & Pick<CreateBuiltinDoctorChecksOptions, 'source' | 'rules'>,
  vueDiagnostics: readonly Diagnostic[],
  registry: ReadonlyMap<string, DoctorRuleDefinition>,
  cache?: ComponentCheckCache
): RuleExecutionResult {
  const component = checkComponents(options, cache)
  const { checks, skippedChecks } = createBuiltinDoctorChecks(options, component.checks)
  const diagnostics: Diagnostic[] = []
  for (const group of [component.diagnostics, vueDiagnostics]) {
    for (const diagnostic of group) {
      const rule = registry.get(diagnostic.code)
      if (!rule) throw new Error(`Diagnostic returned undeclared rule ${diagnostic.code}.`)
      if (isDoctorRuleEnabled(rule, options.rules)) diagnostics.push(diagnostic)
    }
  }
  return { diagnostics, checks, skippedChecks, reports: [] }
}
