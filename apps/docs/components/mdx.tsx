import { dirname, join } from 'node:path/posix'
import type { AnchorHTMLAttributes } from 'react'
import pathMap from '@/content/generated/paths.json'
import defaultComponents from 'fumadocs-ui/mdx'

const sourceFiles: Record<string, string> = pathMap
const routes = new Map(Object.entries(sourceFiles).map(([url, file]) => [file, url]))

export function getGuideComponents(url: string) {
  function GuideLink({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
    const match = href?.match(/^(\.{1,2}\/[^?#]+\.md)([?#].*)?$/)
    if (match) {
      const file = join(dirname(sourceFiles[url]), match[1])
      const target = routes.get(file)
      if (!target) throw new Error(`Unmapped Markdown link in ${sourceFiles[url]}: ${href}`)
      href = target + (match[2] ?? '')
    }
    return <defaultComponents.a href={href} {...props} />
  }
  return { ...defaultComponents, a: GuideLink }
}

export const useMDXComponents = () => defaultComponents

declare global {
  type MDXProvidedComponents = typeof defaultComponents
}
