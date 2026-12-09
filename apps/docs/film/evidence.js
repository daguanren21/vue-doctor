// Public fixture: only the data shown in the demonstration, never a session transcript.
const file = 'src/OrbitList.vue'
const line = 7
const finding = { file, line, column: 5, ruleCode: 'vue-template-v-for-key', shortLocation: `${file}:${line}` }

export const evidence = {
  project: 'lumen-list',
  vueVersion: '3.5.47',
  agent: 'OMP',
  finding,
  mcp: { waitObserved: { selected: 1, finding } },
  sourceContext: { addedToken: ':key="orbit.id"' },
  edit: { surface: 'OMP file tool', operation: 'edit', file, line },
  rescan: { diff: { before: 1, after: 0 }, coverage: { status: 'complete' }, rule: { status: 'checked' } },
}
