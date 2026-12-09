'use client'

import { usePathname } from 'next/navigation'
import type { Item, Separator } from 'fumadocs-core/page-tree'
import { SidebarItem } from 'fumadocs-ui/components/sidebar/base'

export function GuideGroup({ item }: { item: Separator }) {
  return <p className="guide-group">{item.name}</p>
}

export function GuideItem({ item }: { item: Item }) {
  const active = usePathname().replace(/\/$/, '') === item.url
  return <SidebarItem className="guide-link" href={item.url} external={item.external} active={active}>{item.name}</SidebarItem>
}
