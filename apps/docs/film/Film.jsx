import React, { useEffect, useState } from 'react'
import { AbsoluteFill, Sequence, cancelRender, continueRender, delayRender, staticFile } from 'remotion'
import { Stage } from './Stage.jsx'
import { AuthorizeScene } from './scenes/AuthorizeScene.jsx'
import { EditScene } from './scenes/EditScene.jsx'
import { FindingScene } from './scenes/FindingScene.jsx'
import { McpHandoffScene } from './scenes/McpHandoffScene.jsx'
import { VerifiedScene } from './scenes/VerifiedScene.jsx'
import { colors, fonts } from './theme.jsx'
import { fps, scenes } from './timeline.mjs'

let fontPromise
function loadFont() {
  return (fontPromise ??= new FontFace('FilmSans', `url(${staticFile('geist-latin.woff2')})`, {
    weight: '100 900',
  })
    .load()
    .then((face) => document.fonts.add(face)))
}

const range = ({ start, end }) => ({
  from: Math.round(start * fps),
  durationInFrames: Math.round((end - start) * fps),
  durationSec: end - start,
})

export function Film() {
  const [handle] = useState(() => delayRender('Loading local Geist Latin font'))
  useEffect(() => {
    loadFont().then(() => continueRender(handle), cancelRender)
  }, [handle])

  const finding = range(scenes.finding)
  const authorize = range(scenes.authorize)
  const mcp = range(scenes.mcp)
  const edit = range(scenes.edit)
  const verified = range(scenes.verified)

  return (
    <AbsoluteFill style={{ background: colors.bg, fontFamily: fonts.sans }}>
      <Stage>
        <Sequence from={finding.from} durationInFrames={finding.durationInFrames}>
          <FindingScene durationSec={finding.durationSec} />
        </Sequence>
        <Sequence from={authorize.from} durationInFrames={authorize.durationInFrames}>
          <AuthorizeScene durationSec={authorize.durationSec} />
        </Sequence>
        <Sequence from={mcp.from} durationInFrames={mcp.durationInFrames}>
          <McpHandoffScene durationSec={mcp.durationSec} />
        </Sequence>
        <Sequence from={edit.from} durationInFrames={edit.durationInFrames}>
          <EditScene durationSec={edit.durationSec} />
        </Sequence>
        <Sequence from={verified.from} durationInFrames={verified.durationInFrames}>
          <VerifiedScene durationSec={verified.durationSec} />
        </Sequence>
      </Stage>
    </AbsoluteFill>
  )
}
