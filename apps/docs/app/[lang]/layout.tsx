import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { SiteProvider } from '@/components/site-provider'
import { i18nProvider } from 'fumadocs-ui/i18n'
import { i18n, translations } from '@/lib/i18n'
import '../global.css'

export const metadata: Metadata = {
  title: { default: 'Vue Doctor', template: '%s · Vue Doctor' },
  description: 'Diagnose Vue projects with findings, source evidence and coverage.'
}

export const dynamicParams = false
export const generateStaticParams = () => i18n.languages.map(lang => ({ lang }))

export default async function Layout({ children, params }: LayoutProps<'/[lang]'>) {
  const route = await params
  const lang = i18n.languages.find(locale => locale === route.lang) ?? notFound()
  return <html lang={lang} suppressHydrationWarning>
    <body className="flex min-h-screen flex-col">
      <SiteProvider i18n={i18nProvider(translations, lang)}>{children}</SiteProvider>
    </body>
  </html>
}
