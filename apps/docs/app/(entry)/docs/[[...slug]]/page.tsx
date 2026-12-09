import { i18n } from '@/lib/i18n'
import { source } from '@/lib/source'
import { StaticRedirect } from '@/lib/static-redirect'

export const dynamicParams = false
export const generateStaticParams = () => [
  ...source.getPages(i18n.defaultLanguage).map(page => ({ slug: page.slugs })),
  { slug: ['why'] },
]

export default async function GuideEntry({ params }: PageProps<'/docs/[[...slug]]'>) {
  const { slug = [] } = await params
  const path = slug.join('/')
  return <StaticRedirect to={`/${i18n.defaultLanguage}/docs/${path && path !== 'why' ? `${path}/` : ''}`} />
}
