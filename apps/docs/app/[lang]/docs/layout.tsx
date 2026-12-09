import { DocsLayout } from 'fumadocs-ui/layouts/notebook'
import { ReadingHeader } from '@/components/site-header'
import { GuideGroup, GuideItem } from '@/components/guide-rail'
import { source } from '@/lib/source'
import { baseOptions } from '@/lib/layout'

export default async function Layout({ children, params }: LayoutProps<'/[lang]/docs'>) {
  const { lang } = await params
  const options = baseOptions(lang)
  return <DocsLayout {...options} nav={{ ...options.nav, mode: 'top' }} slots={{ header: ReadingHeader }}
    sidebar={{ components: { Item: GuideItem, Separator: GuideGroup } }} tree={source.getPageTree(lang)}>
    {children}
  </DocsLayout>
}
