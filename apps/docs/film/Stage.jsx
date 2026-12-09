import React from 'react'
import { useCurrentFrame } from 'remotion'
import { evidence } from './evidence.js'
import { colors, fonts, ProbeVMark } from './theme.jsx'
import { duration, fps, scenes } from './timeline.mjs'

export function Stage({ children }) {
  const frame = useCurrentFrame()
  const t = frame / fps
  const resolved = t >= scenes.verified.start

  const glowColor = resolved ? 'rgba(78, 201, 138, .11)' : 'rgba(62, 197, 216, .12)'
  const accentLine = resolved ? colors.success : colors.accent

  return (
    <div
      style={{
        position: 'relative',
        width: 1920,
        height: 1080,
        backgroundColor: colors.bg,
        backgroundImage:
          'linear-gradient(rgba(236, 238, 242, 0.028) 1px, transparent 1px), linear-gradient(90deg, rgba(236, 238, 242, 0.028) 1px, transparent 1px)',
        backgroundSize: '40px 40px',
        fontFamily: fonts.sans,
        color: colors.text,
        overflow: 'hidden',
      }}
    >
      {/* Subtle Probe V ambient field */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: `radial-gradient(920px 520px at 50% 6%, ${glowColor}, transparent 72%)`,
          pointerEvents: 'none',
        }}
      />

      {/* Slim persistent top chrome aligned to the 1680px stage */}
      <header
        style={{
          position: 'absolute',
          top: 0,
          left: 120,
          width: 1680,
          height: 84,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <ProbeVMark size={38} />
          <span style={{ fontSize: 28, fontWeight: 650, letterSpacing: '-0.025em', color: colors.text }}>
            Vue Doctor
          </span>
          <span style={{ width: 1, height: 22, background: colors.borderStrong }} />
          <span style={{ fontFamily: fonts.mono, fontSize: 23, color: colors.muted }}>
            {evidence.project}
            <span style={{ color: colors.faint }}> · </span>
            Vue {evidence.vueVersion}
          </span>
        </div>

        <div style={{ width: 180, height: 3, background: colors.borderStrong }}>
          <div style={{ width: `${100 * t / duration}%`, height: '100%', background: accentLine }} />
        </div>
      </header>

      {/* Single centered focal stage (leaves 104px bottom safe zone for player controls) */}
      <main
        style={{
          position: 'absolute',
          left: 120,
          top: 104,
          width: 1680,
          height: 872,
          borderRadius: 22,
          background: colors.surface,
          border: `1px solid ${colors.border}`,
          boxShadow: '0 28px 80px -28px rgba(0, 0, 0, 0.78)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 160,
            right: 160,
            height: 2,
            background: `linear-gradient(90deg, transparent, ${accentLine}, transparent)`,
            pointerEvents: 'none',
          }}
        />
        {children}
      </main>
    </div>
  )
}
