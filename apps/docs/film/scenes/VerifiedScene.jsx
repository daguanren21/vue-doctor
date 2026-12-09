import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from '../evidence.js'
import { clamp, colors, fonts } from '../theme.jsx'
import { fps } from '../timeline.mjs'

export function VerifiedScene() {
  const t = useCurrentFrame() / fps
  const reveal = clamp(t, [0.12, .8], [0, 1])
  const { diff, coverage, rule } = evidence.rescan
  return <div style={{
    position: 'absolute', inset: 0, padding: '70px 90px', display: 'flex',
    flexDirection: 'column', justifyContent: 'center', gap: 34,
    opacity: clamp(t, [0, .24], [0, 1]),
  }}>
    <div style={{ font: `34px ${fonts.mono}`, color: colors.muted }}>{evidence.finding.shortLocation}</div>
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 55, fontSize: 220, lineHeight: 1, fontWeight: 650, letterSpacing: '-.05em' }}>
      <span style={{ color: colors.warning }}>{diff.before}</span>
      <span style={{ fontSize: 94, color: colors.faint }}>→</span>
      <span style={{ color: colors.successStrong, opacity: reveal }}>{diff.after}</span>
      <span style={{ fontSize: 64, letterSpacing: '-.025em' }}>findings</span>
    </div>
    <div style={{ borderTop: `1px solid ${colors.borderStrong}`, paddingTop: 32, color: colors.success, font: `38px ${fonts.mono}`, opacity: reveal }}>
      Rescan: {coverage.status} <span style={{ color: colors.muted }}> / </span> Rule: {rule.status}
    </div>
  </div>
}
