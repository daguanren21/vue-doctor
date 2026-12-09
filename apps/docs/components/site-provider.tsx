'use client'

import type { ComponentProps } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { RootProvider } from 'fumadocs-ui/provider/next'
import { publicPath } from '@/lib/public-path'

export function SiteProvider({ i18n, children }: ComponentProps<typeof RootProvider>) {
  const router = useRouter()
  const pathname = usePathname()
  return <RootProvider search={{ options: { type: 'static', api: publicPath('/search-index.json') } }} i18n={{ ...i18n, onLocaleChange(locale) {
    const { search, hash } = window.location
    const path = pathname.replace(/^\/[^/]+/, `/${locale}`)
    const anchors: Record<string, string> = JSON.parse(document.getElementById('nd-page')?.dataset.translatedAnchors ?? '{}')
    router.push(path + search + (anchors[hash] ?? hash))
  } }}>{children}</RootProvider>
}
