'use client'

import { useState, useRef, useEffect } from 'react'

const RUN_COMMAND = 'npx @daguanren21/vue-doctor --inspect'

export function HomeCommand({ zh }: { zh: boolean }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(RUN_COMMAND)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="home-cmd" role="region" aria-label={zh ? '快速运行命令' : 'Runnable command'}>
      <div className="home-cmd-code">
        <span className="home-cmd-prompt" aria-hidden="true">$</span>
        <code>{RUN_COMMAND}</code>
      </div>
      <button
        type="button"
        className="home-cmd-copy"
        onClick={handleCopy}
        aria-label={copied ? (zh ? '已复制命令' : 'Command copied') : (zh ? '复制运行命令' : 'Copy command')}
      >
        {copied ? (
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="5.5" y="5.5" width="7.5" height="8" rx="1.5" />
            <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
          </svg>
        )}
        <span>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? (zh ? '已复制到剪贴板' : 'Copied to clipboard') : ''}
      </span>
    </div>
  )
}
