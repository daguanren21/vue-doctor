'use client'

import { useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { publicPath } from '@/lib/public-path'
import { cues, duration } from '../film/timeline.mjs'

const film = publicPath('/media/fix-agent')
const captions = [
  { lang: 'en', label: 'English', src: `${film}.en.vtt` },
  { lang: 'zh-CN', label: '简体中文', src: `${film}.zh-CN.vtt` },
] as const

export function WorkflowFilm({ lang }: { lang: string }) {
  const zh = lang === 'zh-CN'
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  function closeDialog() {
    videoRef.current?.pause()
    setOpen(false)
    dialogRef.current?.close()
  }

  function handleOpen() {
    dialogRef.current?.showModal()
    setOpen(true)
  }

  function handleDialogClose() {
    triggerRef.current?.focus()
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current) {
      closeDialog()
    }
  }

  return (
    <div className="film-entry" id="workflow-film">
      <button
        ref={triggerRef}
        type="button"
        className="film-trigger"
        onClick={handleOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="workflow-film-dialog"
      >
        <span className="film-thumb" aria-hidden="true">
          <img
            src={`${film}-poster.jpg`}
            alt=""
            width="160"
            height="90"
            decoding="async"
          />
          <span className="film-thumb-play">
            <svg width="11" height="12" viewBox="0 0 12 12" fill="currentColor">
              <path d="M2.5 1.75a.6.6 0 0 1 .9-.52l7.1 4.25a.6.6 0 0 1 0 1.04L3.4 10.77a.6.6 0 0 1-.9-.52V1.75Z" />
            </svg>
          </span>
        </span>
        <span className="film-trigger-copy">
          <span className="film-trigger-title">
            {zh ? `看 ${duration} 秒演示` : `Watch the ${duration}s demo`}
          </span>
          <span className="film-trigger-meta">
            {zh ? 'Inspector → MCP → 复扫验证' : 'Inspector → MCP → rescan'}
          </span>
        </span>
      </button>

      <dialog
        ref={dialogRef}
        id="workflow-film-dialog"
        className="film-dialog"
        aria-labelledby="workflow-film-title"
        onCancel={event => { event.preventDefault(); closeDialog() }}
        onClose={handleDialogClose}
        onClick={handleBackdropClick}
      >
        <div className="film-dialog-surface">
          <div className="film-dialog-head">
            <div className="film-dialog-titles">
              <span className="film-dialog-eyebrow">Inspector × MCP</span>
              <h2 id="workflow-film-title">
                {zh ? '看 Agent 修好一行 Vue 代码' : 'Watch an agent fix one line of Vue'}
              </h2>
            </div>
            <button
              autoFocus
              type="button"
              className="film-dialog-close"
              onClick={closeDialog}
              aria-label={zh ? '关闭演示视频' : 'Close demo video'}
            >
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>

          <div className="workflow-player-shell">
            {open && (
              <video
                ref={videoRef}
                className="workflow-player"
                width="1280"
                height="720"
                controls
                autoPlay
                playsInline
                preload="metadata"
                poster={`${film}-poster.jpg`}
                aria-labelledby="workflow-film-title"
              >
                <source src={`${film}.mp4`} type="video/mp4" />
                {captions.map(track => (
                  <track
                    key={track.lang}
                    kind="captions"
                    src={track.src}
                    srcLang={track.lang}
                    label={track.label}
                  />
                ))}
                <a href={`${film}.mp4`} download>
                  {zh ? '下载演示视频' : 'Download the walkthrough video'}
                </a>
              </video>
            )}
          </div>

          <div className="workflow-film-foot">
            <details className="film-transcript">
              <summary>{zh ? '文字版' : 'Transcript'}</summary>
              <ol>
                {cues.map(cue => (
                  <li key={cue.start}>
                    <span>{new Date(cue.start * 1000).toISOString().slice(14, 19)}</span>
                    <span>{zh ? cue['zh-CN'] : cue.en}</span>
                  </li>
                ))}
              </ol>
            </details>
            <Link
              className="film-dialog-mcp"
              href={`/${lang}/docs/mcp`}
              onClick={closeDialog}
            >
              {zh ? '连接自己的 Agent →' : 'Connect your agent →'}
            </Link>
          </div>
        </div>
      </dialog>
    </div>
  )
}
