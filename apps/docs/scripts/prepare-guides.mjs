import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Project the GitHub guides without re-parsing their Markdown. Web destinations
// are resolved when Fumadocs renders an actual link, never inside code samples.
const root = fileURLToPath(new URL('../../../', import.meta.url))
const out = fileURLToPath(new URL('../content/generated/', import.meta.url))
const guides = 'docs/guide'
const sources = (await readdir(join(root, guides)))
  .filter(name => name.endsWith('.md')).map(name => `${guides}/${name}`)
const pages = new Map(sources.map(file => {
  const zh = file.endsWith('.zh-CN.md')
  const name = basename(file).replace(/(?:\.zh-CN)?\.md$/, '')
  const slug = name === 'README' ? 'index' : name
  const locale = zh ? 'zh-CN' : 'en'
  return [file, { zh, slug, url: `/${locale}/docs${slug === 'index' ? '' : `/${slug}`}` }]
}))

function articleBody(body, file, page) {
  // Only remove this page's exact GitHub navigation paragraph. A translated
  // link, example, or any later occurrence inside the article is untouched.
  const { zh, slug } = page
  const readme = zh ? 'README.zh-CN.md' : 'README.md'
  const translated = basename(file).replace(/(?:\.zh-CN)?\.md$/, zh ? '.md' : '.zh-CN.md')
  const links = []
  if (slug !== 'quickstart') links.push(`[${zh ? '快速上手' : 'Quick start'}](./quickstart${zh ? '.zh-CN' : ''}.md)`)
  if (slug !== 'index') links.push(`[${zh ? '文档索引' : 'Guide'}](./${readme})`)
  links.push(`[${zh ? 'English' : '简体中文'}](./${translated})`)
  const first = /^\s*?([^\r\n]+)\r?\n(?:\r?\n|$)/.exec(body)
  return first?.[1] === links.join(' · ') ? body.slice(first[0].length) : body
}

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await writeFile(join(out, 'paths.json'), JSON.stringify(Object.fromEntries(
  Array.from(pages, ([file, page]) => [page.url, file])
)))
for (const [file, page] of pages) {
  const markdown = await readFile(join(root, file), 'utf8')
  const match = /^# (.+)\r?\n([\s\S]*)$/.exec(markdown)
  if (!match) throw new Error(`Expected a level-one title: ${file}`)
  const suffix = page.zh ? '.zh-CN' : ''
  await writeFile(join(out, `${page.slug}${suffix}.md`), `---\ntitle: ${JSON.stringify(match[1])}\n---\n\n${articleBody(match[2], file, page)}`)
}

for (const zh of [false, true]) {
  const meta = { pages: [zh ? '---开始使用---' : '---Start here---', 'index', 'quickstart',
    zh ? '---排查与修复---' : '---Investigate and fix---', 'inspector', 'mcp', 'rules', 'reports',
    zh ? '---接入项目---' : '---Project setup---', 'configuration', 'usage',
    zh ? '---进阶---' : '---Advanced---', 'custom-rules', 'performance', '...'] }
  await writeFile(join(out, zh ? 'meta.zh-CN.json' : 'meta.json'), JSON.stringify(meta))
}
