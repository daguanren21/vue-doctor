'use client'

import { useEffect } from 'react'
import { publicPath } from './public-path'

export function StaticRedirect({ to }: { to: `/${string}` }) {
  const href = publicPath(to)
  useEffect(() => {
    window.location.replace(href + window.location.search + window.location.hash)
  }, [href])
  return <>
    <noscript><meta httpEquiv="refresh" content={`0;url=${href}`} /></noscript>
    <a href={href}>Vue Doctor →</a>
  </>
}
