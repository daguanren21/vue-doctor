import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { DocsBody, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/notebook/page'
import { getGuideComponents } from '@/components/mdx'
import { source } from '@/lib/source'

type Props = PageProps<'/[lang]/docs/[[...slug]]'>

export const dynamicParams = false
export const generateStaticParams = ({ params }: { params: { lang: string } }) =>
  source.getPages(params.lang).map(page => ({ slug: page.slugs }))

async function getPage(params: Props['params']) {
  const { slug, lang } = await params
  return source.getPage(slug, lang) ?? notFound()
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await getPage(params)
  return { title: page.data.title }
}

export default async function Page({ params }: Props) {
  const page = await getPage(params)
  const alternate = source.getPage(page.slugs, page.locale === 'en' ? 'zh-CN' : 'en')
  const [{ body: MDX, toc }, translated] = await Promise.all([page.data.load(), alternate?.data.load()])
  const other = translated?.toc ?? []
  const parallel = toc.length === other.length && toc.every((heading, i) => heading.depth === other[i].depth)
  const anchors = Object.fromEntries(toc.map((heading, i) => [
    encodeURI(heading.url),
    (parallel ? other[i] : other.find(item => item.url === heading.url))?.url ?? '',
  ]))
  return <DocsPage toc={toc} data-translated-anchors={JSON.stringify(anchors)}>
    <DocsTitle>{page.data.title}</DocsTitle>
    <DocsBody><MDX components={getGuideComponents(page.url)} /></DocsBody>
  </DocsPage>
}
