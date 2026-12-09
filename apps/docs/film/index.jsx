import React from 'react'
import { Composition, registerRoot } from 'remotion'
import { Film } from './Film.jsx'
import { duration, fps } from './timeline.mjs'

function Root() {
  return (
    <Composition
      id="FixAgent"
      component={Film}
      width={1920}
      height={1080}
      fps={fps}
      durationInFrames={Math.round(duration * fps)}
    />
  )
}

registerRoot(Root)
