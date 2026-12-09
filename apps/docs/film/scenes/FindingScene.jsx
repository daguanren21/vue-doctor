import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from '../evidence.js'
import { clamp, colors, easeInOut, fonts, OrbitListItem, VueTag } from '../theme.jsx'
import { fps } from '../timeline.mjs'

const ROW_HEIGHT = 76

export function FindingScene({ durationSec }) {
  const frame = useCurrentFrame()
  const t = frame / fps

  // Instant motion from frame 0: Probe V scan beam sweeps lines 5 -> 7 and locks warning.
  const scanY = clamp(t, [0.02, 0.62], [18, ROW_HEIGHT * 2 + 38], easeInOut)
  const scanOpacity = clamp(t, [0.0, 0.08], [0.95, 1]) * clamp(t, [0.58, 0.85], [1, 0])
  const hitReveal = clamp(t, [0.46, 0.86], [0, 1])
  const exitFade = clamp(t, [durationSec - 0.24, durationSec], [1, 0])

  const codeRows = [
    { num: 5, indent: 0, content: <VueTag name="template" /> },
    { num: 6, indent: 2, content: <VueTag name="ul" /> },
    { num: 7, indent: 4, hit: true, content: <OrbitListItem /> },
    { num: 8, indent: 2, content: <VueTag name="ul" closing /> },
    { num: 9, indent: 0, content: <VueTag name="template" closing /> },
  ]

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        padding: '80px 64px',
        display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 46,
        opacity: exitFade,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 36 }}>
        <strong style={{ fontSize: 92, lineHeight: 1, letterSpacing: '-0.045em' }}>Missing <code style={{ color: colors.warning }}>:key</code></strong>
        <span style={{ fontFamily: fonts.mono, fontSize: 28, color: colors.muted }}>{evidence.finding.ruleCode}</span>
      </div>

      {/* Primary source code surface anchored at visual center */}
      <div
        style={{
          position: 'relative',
          borderRadius: 16,
          background: colors.well,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
        }}
      >
        {/* File path + exact diagnostic message */}
        <div
          style={{
            height: 70,
            padding: '0 32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: colors.elevated,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontFamily: fonts.mono, fontSize: 30, fontWeight: 650 }}>
            <span style={{ color: colors.text }}>{evidence.finding.file}</span>
            <span style={{ color: colors.accent }}>:{evidence.finding.line}:{evidence.finding.column}</span>
          </div>
        </div>

        {/* Code lines 5-9 */}
        <div style={{ position: 'relative', padding: '24px 0' }}>
          {codeRows.map((row) => {
            const isHit = Boolean(row.hit)
            return (
              <div
                key={row.num}
                style={{
                  position: 'relative',
                  height: ROW_HEIGHT,
                  padding: '0 36px 0 28px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: isHit ? `rgba(230, 184, 76, ${0.14 * hitReveal})` : 'transparent',
                  borderLeft: isHit
                    ? `5px solid rgba(230, 184, 76, ${hitReveal})`
                    : '5px solid transparent',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', fontFamily: fonts.mono, fontSize: 35, letterSpacing: '-0.015em', whiteSpace: 'pre' }}>
                  <span
                    style={{
                      width: 64,
                      textAlign: 'right',
                      paddingRight: 28,
                      color: isHit ? colors.warning : colors.faint,
                      fontWeight: isHit ? 700 : 500,
                      userSelect: 'none',
                    }}
                  >
                    {row.num}
                  </span>
                  <span>{' '.repeat(row.indent)}</span>
                  <span>{row.content}</span>
                </div>

              </div>
            )
          })}

          {/* Cold-cyan Probe V scan beam */}
          {scanOpacity > 0.01 && (
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: 24 + scanY,
                height: 3,
                opacity: scanOpacity,
                background: 'linear-gradient(90deg, transparent 2%, #3ec5d8 24%, #9cf2ff 50%, #3ec5d8 76%, transparent 98%)',
                boxShadow: '0 0 26px 6px rgba(62, 197, 216, 0.42)',
                pointerEvents: 'none',
              }}
            />
          )}
        </div>
      </div>

    </div>
  )
}
