import { StaticRedirect } from '@/lib/static-redirect'

export default async function Why({ params }: PageProps<'/[lang]/docs/why'>) {
  const { lang } = await params
  return <StaticRedirect to={`/${lang}/docs/`} />
}
