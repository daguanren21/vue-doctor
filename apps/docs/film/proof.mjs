// Optional editorial QA: decode the distributed MP4, not the Remotion scene.
// Requires a local ffmpeg. Tile width is also the target embed-review width.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { proofMoments } from './timeline.mjs'

const root = fileURLToPath(new URL('./', import.meta.url))
const media = fileURLToPath(new URL('../public/media/fix-agent.mp4', import.meta.url))
const proof = fileURLToPath(new URL('./proof/', import.meta.url))

rmSync(proof, { recursive: true, force: true })
mkdirSync(proof, { recursive: true })

for (const [i, t] of proofMoments.entries()) {
  const n = String(i + 1).padStart(2, '0')
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-y',
    '-ss', String(t),
    '-i', media,
    '-frames:v', '1',
    '-vf', 'scale=600:-2:flags=lanczos',
    '-q:v', '2',
    `${proof}${n}.jpg`,
  ])
}

execFileSync('ffmpeg', [
  '-v', 'error',
  '-y',
  '-start_number', '1',
  '-i', `${proof}%02d.jpg`,
  '-vf', `tile=2x${Math.ceil(proofMoments.length / 2)}:nb_frames=${proofMoments.length}:padding=8:margin=8:color=0x252a33`,
  '-frames:v', '1',
  `${root}contact-sheet.png`,
])
