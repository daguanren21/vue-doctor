import { createRequire } from 'node:module'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../', import.meta.url))
const out = join(app, 'out')
const visited = new Set()
const notices = new Map()
const licenseFile = /^(?:licen[cs]e|notice|copying|copyright|third[-_ ]party[-_ ]notices?)(?:$|[.-])/i

function collect(dir, owner) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !licenseFile.test(entry.name)) continue
    const text = readFileSync(join(dir, entry.name), 'utf8').trim()
    if (!text) continue
    if (!notices.has(text)) notices.set(text, new Set())
    notices.get(text).add(owner)
  }
}

// Include a superset of the runtime licenses: tree shaking must not drop a notice.
function visit(dir) {
  dir = realpathSync(dir)
  if (visited.has(dir)) return
  visited.add(dir)
  const manifestPath = join(dir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const owner = `${manifest.name}@${manifest.version}`
  collect(dir, owner)
  if (manifest.name === 'next') {
    const compiled = join(dir, 'dist/compiled')
    for (const file of readdirSync(compiled, { recursive: true })) {
      if (licenseFile.test(basename(file))) {
        const full = join(compiled, file)
        if (!lstatSync(full).isFile()) continue
        const text = readFileSync(full, 'utf8').trim()
        if (!notices.has(text)) notices.set(text, new Set())
        notices.get(text).add(`${owner} (${file.split('/').slice(0, -1).join('/')})`)
      }
    }
  }
  const require = createRequire(manifestPath)
  for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
    const base = require.resolve.paths(dep)?.find(path => existsSync(join(path, dep, 'package.json')))
    if (base) visit(join(base, dep))
  }
}
visit(app)
const sections = [...notices].map(([text, owners]) => `${[...owners].sort().join(', ')}\n\n${text}`).sort()
writeFileSync(join(out, 'THIRD-PARTY-NOTICES.txt'), ['Vue Doctor documentation — third-party notices', ...sections].join('\n\n' + '='.repeat(72) + '\n\n') + '\n')

// Only the static language routes, search data, public film and Next client assets are deployable.
const route = /^(?:(?:en|zh-CN|docs|404|_not-found)\/(?:[\w-]+\/)*)?(?:index\.html|index\.txt|__next[\w.()!$-]*\.txt)$/
const clientAsset = /^_next\/static\/[^\s\\]+?\.(?:js|css|woff2?|svg)$/
const publicFile = /^(?:404\.html|icon\.svg|search-index\.json|THIRD-PARTY-NOTICES\.txt|media\/fix-agent(?:\.mp4|-poster\.jpg|\.(?:en|zh-CN)\.vtt))$/
for (const name of readdirSync(out, { recursive: true })) {
  const path = join(out, name)
  const stat = lstatSync(path)
  if (stat.isDirectory()) continue
  const url = relative(out, path).replaceAll('\\', '/')
  if (!stat.isFile() || stat.nlink !== 1 || !(route.test(url) || clientAsset.test(url) || publicFile.test(url))) throw new Error(`Unexpected Pages artifact: ${name}`)
}
