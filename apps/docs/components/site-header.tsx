'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { useI18n } from 'fumadocs-ui/contexts/i18n'
import { useHomeLayout } from 'fumadocs-ui/layouts/home'
import { useNotebookLayout } from 'fumadocs-ui/layouts/notebook'
import { LanguageSelect } from 'fumadocs-ui/layouts/shared/slots/language-select'
import { FullSearchTrigger, SearchTrigger } from 'fumadocs-ui/layouts/shared/slots/search-trigger'
import { ThemeSwitch } from 'fumadocs-ui/layouts/shared/slots/theme-switch'
import { Popover, PopoverTrigger, PopoverContent } from 'fumadocs-ui/components/ui/popover'

function MenuIcon() {
  return <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"><path d="M4 6.5h16M4 12h16M4 17.5h16" /></svg>
}

function SiteHeader({ brand, navigation, menu }: { brand: ReactNode; navigation?: ReactNode; menu: ReactNode }) {
  const zh = useI18n().locale === 'zh-CN'
  return <header className="site-header">
    {brand}
    {navigation}
    <div className="site-tools">
      <FullSearchTrigger className="site-search-full" />
      <SearchTrigger className="site-search-sm" />
      <a className="site-github" href="https://github.com/daguanren21/vue-doctor" aria-label={zh ? 'Vue Doctor 的 GitHub 仓库' : 'Vue Doctor on GitHub'}>GitHub</a>
      <LanguageSelect className="site-language"><span aria-hidden="true">{zh ? '中文' : 'EN'} ▾</span></LanguageSelect>
      <ThemeSwitch className="site-theme" />
      {menu}
    </div>
  </header>
}

export function HomeHeader() {
  const { slots, navItems } = useHomeLayout()
  const zh = useI18n().locale === 'zh-CN'
  const links = navItems.map(item => 'url' in item && item.url && <Link key={item.url} href={item.url}>{item.text}</Link>)
  return <SiteHeader brand={slots.navTitle && <slots.navTitle className="site-brand" />}
    navigation={<nav className="site-home-links" aria-label={zh ? '文档' : 'Documentation'}>{links}</nav>}
    menu={<Popover>
      <PopoverTrigger className="site-menu site-home-menu" aria-label={zh ? '文档导航' : 'Documentation menu'}><MenuIcon /></PopoverTrigger>
      <PopoverContent align="end" className="site-menu-links">{links}</PopoverContent>
    </Popover>} />
}

export function ReadingHeader() {
  const { slots } = useNotebookLayout()
  return <SiteHeader brand={slots.navTitle && <slots.navTitle className="site-brand" />}
    menu={<>
      <slots.sidebar.trigger className="site-menu site-drawer-trigger"><MenuIcon /></slots.sidebar.trigger>
      <slots.sidebar.collapseTrigger className="site-menu site-collapse-trigger"><MenuIcon /></slots.sidebar.collapseTrigger>
    </>} />
}
