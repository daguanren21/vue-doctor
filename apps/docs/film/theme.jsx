import React from 'react'
import { Easing, interpolate } from 'remotion'

// Exact Probe V dark tokens aligned with design/doctor.css.
export const colors = {
  bg: '#0d0f12',
  surface: '#14171c',
  panel: '#1c2027',
  well: '#0a0c0f',
  elevated: '#101318',
  border: '#252a33',
  borderStrong: '#38424f',
  text: '#eceef2',
  muted: '#9ca3af',
  faint: '#767f8c',
  accent: '#3ec5d8',
  accentSoft: '#112830',
  accentGlow: 'rgba(62, 197, 216, 0.22)',
  success: '#4ec98a',
  successBg: '#12291e',
  successStrong: '#7ef2b8',
  warning: '#e6b84c',
  warningBg: '#332712',
  error: '#f4909a',
  errorBg: '#331920',
  codeTag: '#67d5e6',
  codePunct: '#7d8796',
  codeAttr: '#cfd8e3',
  codeString: '#a9dcb5',
}

export const fonts = {
  sans: 'FilmSans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: '"SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
}

export const easeOut = Easing.bezier(0.22, 1, 0.36, 1)
export const easeInOut = Easing.bezier(0.4, 0, 0.2, 1)

export const clamp = (value, inRange, outRange, easing = easeOut) =>
  interpolate(value, inRange, outRange, {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing,
  })

export function ProbeVMark({ size = 34 }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
        background: colors.accentSoft,
        border: '1px solid rgba(62, 197, 216, 0.3)',
        color: colors.accent,
        flexShrink: 0,
      }}
    >
      <svg viewBox="0 0 32 32" width={Math.round(size * 0.78)} height={Math.round(size * 0.78)} fill="none">
        <path
          d="m9.5 9.5 6.5 14 6.5-14M12 15h8"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="15" r="1.9" fill="currentColor" />
      </svg>
    </span>
  )
}

export function Badge({ children, tone = 'accent', style }) {
  const palette = {
    accent: { bg: colors.accentSoft, fg: colors.accent, border: 'rgba(62, 197, 216, 0.34)' },
    warning: { bg: colors.warningBg, fg: colors.warning, border: 'rgba(230, 184, 76, 0.38)' },
    success: { bg: colors.successBg, fg: colors.success, border: 'rgba(78, 201, 138, 0.38)' },
    neutral: { bg: colors.panel, fg: colors.muted, border: colors.border },
  }[tone]

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 16px',
        borderRadius: 8,
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.fg,
        fontFamily: fonts.mono,
        fontSize: 22,
        fontWeight: 650,
        letterSpacing: '0.04em',
        lineHeight: 1,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </span>
  )
}

export function StatusDot({ color, glow = false, size = 11 }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        borderRadius: '50%',
        background: color,
        boxShadow: glow ? `0 0 12px ${color}` : 'none',
        flexShrink: 0,
      }}
    />
  )
}

export function VueTag({ name, closing = false }) {
  return (
    <>
      <span style={{ color: colors.codePunct }}>{closing ? '</' : '<'}</span>
      <span style={{ color: colors.codeTag }}>{name}</span>
      <span style={{ color: colors.codePunct }}>&gt;</span>
    </>
  )
}

export function OrbitListItem({ withKey = false, highlightKey = 0, muted = false }) {
  const punct = muted ? '#b9888f' : colors.codePunct
  const tag = muted ? '#d699a1' : colors.codeTag
  const attr = muted ? '#dfb4ba' : colors.codeAttr
  const str = muted ? '#e5b8be' : colors.codeString
  const expr = muted ? '#f2cfd4' : colors.text

  return (
    <>
      <span style={{ color: punct }}>&lt;</span>
      <span style={{ color: tag }}>li</span>{' '}
      <span style={{ color: attr }}>v-for</span>
      <span style={{ color: punct }}>=</span>
      <span style={{ color: str }}>&quot;orbit in orbits&quot;</span>
      {withKey && (
        <>
          {' '}
          <span
            style={{
              display: 'inline-block',
              padding: '2px 10px',
              margin: '0 1px',
              borderRadius: 8,
              background: `rgba(78, 201, 138, ${0.14 + highlightKey * 0.16})`,
              border: `1px solid rgba(78, 201, 138, ${0.35 + highlightKey * 0.48})`,
              boxShadow: highlightKey > 0.05 ? `0 0 ${Math.round(22 * highlightKey)}px rgba(78, 201, 138, 0.28)` : 'none',
              color: colors.successStrong,
              fontWeight: 650,
            }}
          >
            :key=&quot;orbit.id&quot;
          </span>
        </>
      )}
      <span style={{ color: punct }}>&gt;</span>
      <span style={{ color: punct }}>{'{{ '}</span>
      <span style={{ color: expr }}>orbit.id</span>
      <span style={{ color: punct }}>{' }}'}</span>
      <span style={{ color: punct }}>&lt;/</span>
      <span style={{ color: tag }}>li</span>
      <span style={{ color: punct }}>&gt;</span>
    </>
  )
}
