import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from '../evidence.js'
import { clamp, colors, fonts } from '../theme.jsx'
import { fps } from '../timeline.mjs'

export function AuthorizeScene({ durationSec }) {
  const t = useCurrentFrame() / fps
  const press = clamp(t, [1.05, 1.22, 1.4], [1, .96, 1])
  const sent = t >= 1.22
  return <div style={{
    position: 'absolute', inset: 0, padding: '80px 90px', display: 'grid', alignContent: 'center', gap: 44,
    opacity: clamp(t, [0, .18], [0, 1]) * clamp(t, [durationSec - .18, durationSec], [1, 0]),
  }}>
    <div style={{ font: `34px ${fonts.mono}`, color: colors.muted }}>Inspector · Agent review</div>
    <strong style={{ fontSize: 86, lineHeight: 1.08 }}>1 finding selected</strong>
    <div style={{ font: `42px ${fonts.mono}`, color: colors.accent }}>{evidence.finding.shortLocation}</div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 48, borderTop: `1px solid ${colors.borderStrong}`, paddingTop: 42 }}>
      <span style={{ fontSize: 40, fontWeight: 650, color: colors.bg, background: sent ? colors.accent : colors.text,
        padding: '18px 34px', borderRadius: 10, transform: `scale(${press})` }}>
        {sent ? 'Sent to agent' : 'Fix with Agent'}
      </span>
      <span style={{ font: `30px ${fonts.mono}`, color: colors.muted }}>{sent ? 'Task dispatched' : 'OMP · paired'}</span>
    </div>
  </div>
}
