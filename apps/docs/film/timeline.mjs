export const fps = 30
export const duration = 21
export const posterFrame = Math.round(1.6 * fps)

// Continuous 5-beat flow inside a single centered Probe V stage (21.0s total).
// Adjacent scenes overlap briefly (6 frames / 0.2s) for smooth cross-settle.
export const scenes = {
  finding: { start: 0, end: 4.27 },
  authorize: { start: 4.1, end: 8.47, videoOffset: 0.3 },
  mcp: { start: 8.3, end: 12.27 },
  edit: { start: 12.1, end: 16.47 },
  verified: { start: 16.3, end: 21 },
}

// Decode the published file before, during, and after each handoff.
export const proofMoments = [0.35, posterFrame / fps, 4.65, 5.35, 6.9, 9.3, 11.1, 13.6, 16.85, 19.2]

export const cues = [
  {
    start: 0.4,
    end: 4.0,
    en: 'Line 7: the repeated list item has no key.',
    'zh-CN': '第 7 行：列表项没有 key。',
  },
  {
    start: 4.4,
    end: 8.2,
    en: 'In Inspector, send this finding to the paired agent.',
    'zh-CN': '在 Inspector 中把这一条警告交给已配对的 Agent。',
  },
  {
    start: 8.5,
    end: 12.0,
    en: 'OMP receives the selected file and line over MCP.',
    'zh-CN': 'OMP 通过 MCP 收到文件名和行号。',
  },
  {
    start: 12.4,
    end: 16.2,
    en: 'OMP adds :key="orbit.id" with its file tool.',
    'zh-CN': 'OMP 用文件工具补上 :key="orbit.id"。',
  },
  {
    start: 16.6,
    end: 20.6,
    en: 'Doctor checks the rule again. One warning becomes zero.',
    'zh-CN': 'Doctor 重新检查同一条规则：警告从 1 条变为 0 条。',
  },
]
