import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from '../evidence.js'
import { Badge, clamp, colors, easeInOut, fonts, OrbitListItem, StatusDot, VueTag } from '../theme.jsx'
import { fps } from '../timeline.mjs'

const ROW_HEIGHT = 76

export function EditScene({ durationSec }) {
  const frame = useCurrentFrame()
  const t = frame / fps

  const enter = clamp(t, [0, 0.24], [0, 1])
  const exit = clamp(t, [durationSec - 0.22, durationSec], [1, 0])
  const opacity = enter * exit

  // Line 7 smoothly opens into a crisp single-line unified diff.
  const removeTint = clamp(t, [0.15, 0.55], [0, 1])
  const addExpand = clamp(t, [0.52, 1.04], [0, 1], easeInOut)
  const addOpacity = clamp(t, [0.64, 1.08], [0, 1])
  const keyGlow = clamp(t, [1.05, 1.65], [0, 1])
  const footerReveal = clamp(t, [1.15, 1.55], [0, 1])
  const nextCue = clamp(t, [3.1, 3.8], [0.35, 1])

  const rowStyle = {
    height: ROW_HEIGHT,
    padding: '0 28px 0 24px',
    display: 'flex',
    alignItems: 'center',
    fontFamily: fonts.mono,
    fontSize: 32,
    letterSpacing: '-0.02em',
    whiteSpace: 'pre',
  }

  const gutterStyle = {
    width: 96,
    paddingRight: 24,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    userSelect: 'none',
    flexShrink: 0,
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        padding: '38px 48px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        opacity,
      }}
    >
      {/* Scene header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 60 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <Badge tone="success">{evidence.edit.surface.toUpperCase()}</Badge>
          <span style={{ fontFamily: fonts.mono, fontSize: 34, fontWeight: 650, color: colors.text }}>
            {evidence.edit.operation} · {evidence.edit.file}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Badge tone="neutral">outside Vue Doctor MCP</Badge>
          <Badge tone="neutral" style={{ color: colors.text }}>
            <span style={{ color: colors.success }}>+1</span>
            <span style={{ color: colors.faint }}>/</span>
            <span style={{ color: colors.error }}>-1</span>
          </Badge>
        </div>
      </div>

      {/* Crisp vector git-like diff well (anchored to src/OrbitList.vue) */}
      <div
        style={{
          borderRadius: 16,
          background: colors.well,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: 64,
            padding: '0 30px',
            background: colors.elevated,
            borderBottom: `1px solid ${colors.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontFamily: fonts.mono,
          }}
        >
          <span style={{ fontSize: 27, fontWeight: 650, color: colors.text }}>
            {evidence.edit.file}
            <span style={{ color: colors.accent }}>:{evidence.edit.line}</span>
          </span>
          <span style={{ fontSize: 23, color: colors.faint }}>Unified diff</span>
        </div>

        <div style={{ padding: '18px 0' }}>
          {/* Line 5 */}
          <div style={{ ...rowStyle, borderLeft: '5px solid transparent' }}>
            <span style={{ ...gutterStyle, color: colors.faint }}>
              <span> </span>
              <span>5</span>
            </span>
            <VueTag name="template" />
          </div>

          {/* Line 6 */}
          <div style={{ ...rowStyle, borderLeft: '5px solid transparent' }}>
            <span style={{ ...gutterStyle, color: colors.faint }}>
              <span> </span>
              <span>6</span>
            </span>
            <span>{'  '}</span>
            <VueTag name="ul" />
          </div>

          {/* Removed Line 7 */}
          <div
            style={{
              ...rowStyle,
              background: `rgba(244, 144, 154, ${0.13 * removeTint})`,
              borderLeft: `5px solid rgba(244, 144, 154, ${0.85 * removeTint})`,
            }}
          >
            <span style={{ ...gutterStyle, color: removeTint > 0.3 ? colors.error : colors.warning, fontWeight: 700 }}>
              <span>{removeTint > 0.3 ? '-' : ' '}</span>
              <span>7</span>
            </span>
            <span>{'    '}</span>
            <OrbitListItem muted={removeTint > 0.4} />
          </div>

          {/* Added Line 7 with :key="orbit.id" */}
          <div
            style={{
              height: Math.round(ROW_HEIGHT * addExpand),
              overflow: 'hidden',
              background: 'rgba(78, 201, 138, 0.14)',
              borderLeft: `5px solid rgba(78, 201, 138, ${0.95 * addExpand})`,
            }}
          >
            <div style={{ ...rowStyle, opacity: addOpacity }}>
              <span style={{ ...gutterStyle, color: colors.success, fontWeight: 700 }}>
                <span>+</span>
                <span>7</span>
              </span>
              <span>{'    '}</span>
              <OrbitListItem withKey highlightKey={keyGlow} />
            </div>
          </div>

          {/* Line 8 */}
          <div style={{ ...rowStyle, borderLeft: '5px solid transparent' }}>
            <span style={{ ...gutterStyle, color: colors.faint }}>
              <span> </span>
              <span>8</span>
            </span>
            <span>{'  '}</span>
            <VueTag name="ul" closing />
          </div>

          {/* Line 9 */}
          <div style={{ ...rowStyle, borderLeft: '5px solid transparent' }}>
            <span style={{ ...gutterStyle, color: colors.faint }}>
              <span> </span>
              <span>9</span>
            </span>
            <VueTag name="template" closing />
          </div>
        </div>
      </div>

      {/* Summary & rescan handoff strip */}
      <div
        style={{
          height: 88,
          padding: '0 32px',
          borderRadius: 14,
          background: colors.elevated,
          border: `1px solid ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          opacity: footerReveal,
          transform: `translateY(${(1 - footerReveal) * 10}px)`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontFamily: fonts.mono, fontSize: 26 }}>
          <StatusDot color={colors.success} glow size={11} />
          <span style={{ color: colors.muted }}>Added</span>
          <span style={{ color: colors.successStrong, fontWeight: 650 }}>{evidence.sourceContext.addedToken}</span>
          <span style={{ color: colors.muted }}>at {evidence.finding.shortLocation}</span>
        </div>

        <span
          style={{
            fontFamily: fonts.mono,
            fontSize: 25,
            fontWeight: 600,
            color: colors.accent,
            opacity: nextCue,
          }}
        >
          → Doctor rescan
        </span>
      </div>
    </div>
  )
}
