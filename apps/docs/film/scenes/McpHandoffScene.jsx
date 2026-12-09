import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from '../evidence.js'
import { clamp, colors, easeInOut, fonts, ProbeVMark } from '../theme.jsx'
import { fps } from '../timeline.mjs'

export function McpHandoffScene({ durationSec }) {
  const t = useCurrentFrame() / fps
  const signal = clamp(t, [0.2, 1.65], [0, 1], easeInOut)
  const received = clamp(t, [1.45, 1.9], [0, 1])
  const { file, line } = evidence.mcp.waitObserved.finding
  return <div style={{
    position: 'absolute', inset: 0, padding: '80px 90px', display: 'grid', alignContent: 'center', gap: 65,
    opacity: clamp(t, [0, .2], [0, 1]) * clamp(t, [durationSec - .18, durationSec], [1, 0]),
  }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 26, color: colors.accent, fontSize: 34, fontFamily: fonts.mono }}>
      <ProbeVMark size={52} /> {evidence.mcp.waitObserved.selected} selected finding
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 48, fontSize: 90, fontWeight: 650, letterSpacing: '-.035em' }}>
      Inspector
      <div style={{ position: 'relative', height: 2, background: colors.borderStrong, flex: 1 }}>
        <span style={{ position: 'absolute', left: '50%', bottom: 24, transform: 'translateX(-50%)', font: `32px ${fonts.mono}`, color: colors.muted }}>MCP</span>
        <div style={{ position: 'absolute', top: -6, left: `${signal * 100}%`, width: 14, height: 14, borderRadius: 7, background: colors.accent, boxShadow: `0 0 26px ${colors.accent}` }} />
      </div>
      <span style={{ color: received > .5 ? colors.accent : colors.muted }}>{evidence.agent}</span>
    </div>
    <div style={{ padding: '32px 0', borderTop: `1px solid ${colors.borderStrong}`, font: `46px ${fonts.mono}`, opacity: received }}>
      {file}<strong style={{ color: colors.accent }}>:{line}</strong>
      <span style={{ float: 'right', font: `32px ${fonts.sans}`, color: colors.muted }}>Task received</span>
    </div>
  </div>
}
