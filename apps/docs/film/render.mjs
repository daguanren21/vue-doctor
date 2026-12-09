import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cues, posterFrame } from './timeline.mjs'

const docs = fileURLToPath(new URL('../', import.meta.url))
const media = new URL('../public/media/', import.meta.url)
mkdirSync(media, { recursive: true })

// pnpm exposes the pinned CLI on PATH for package scripts. Offline renderers
// can supply their existing Chromium rather than downloading a headless shell.
const browser = process.env.REMOTION_BROWSER_EXECUTABLE
const render = (command, output, ...options) => {
  const args = [command, 'film/index.jsx', 'FixAgent', `public/media/${output}`, '--public-dir=film/assets', ...options]
  if (browser) args.push(`--browser-executable=${browser}`)
  const child = spawnSync('remotion', args, { cwd: docs, stdio: 'inherit', shell: process.platform === 'win32' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

render('render', 'fix-agent.mp4', '--codec=h264', '--pixel-format=yuv420p', '--color-space=bt709', '--crf=18', '--muted')
render('still', 'fix-agent-poster.jpg', `--frame=${posterFrame}`, '--image-format=jpeg', '--jpeg-quality=90')

const timecode = seconds => new Date(seconds * 1000).toISOString().slice(11, 23)
for (const locale of ['en', 'zh-CN']) {
  const body = cues.map(({ start, end, ...text }) => `${timecode(start)} --> ${timecode(end)}\n${text[locale]}`).join('\n\n')
  writeFileSync(new URL(`fix-agent.${locale}.vtt`, media), `WEBVTT\n\n${body}\n`)
}
