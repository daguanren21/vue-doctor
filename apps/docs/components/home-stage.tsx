'use client'

import { useRef, useState, type KeyboardEvent } from 'react'

// Reproducible CLI examples, not a live scan of the visitor's repository.
const cases = [
  {
    id: 'legacy', pkg: 'packages/legacy', vueVersion: 'vue@2.7.16', file: 'src/SearchField.vue',
    line: 3, rule: 'vue-api-version-unsupported', dependency: 'vue@2.7.16',
    verdict: { en: 'useTemplateRef() needs Vue 3.5 or newer. This app uses Vue 2.7.', zh: 'useTemplateRef() 从 Vue 3.5 才可用。这个应用装的是 Vue 2.7。' },
    lines: [
      <span className="tok-tag">&lt;script setup lang="ts"&gt;</span>,
      <><span className="tok-kw">import</span>{" { onMounted, useTemplateRef } from 'vue'"}</>,
      <><span className="tok-kw">const</span>{' field = '}<span className="tok-fn">useTemplateRef</span>{'('}<span className="tok-str">'search'</span>{')'}</>,
      'onMounted(() => field.value?.focus())',
      <span className="tok-tag">&lt;/script&gt;</span>,
    ],
  },
  {
    id: 'web', pkg: 'packages/web', vueVersion: 'vue@3.5.47', file: 'src/components/ShipmentAction.vue',
    line: 5, rule: 'component-prop-required-missing', dependency: 'order-ui@1.2.0',
    verdict: { en: 'OrderAction requires the shipment prop. This template doesn’t pass it.', zh: 'OrderAction 要求传入 shipment，这里没有传。' },
    lines: [
      <span className="tok-tag">&lt;script setup&gt;</span>,
      <><span className="tok-kw">import</span>{" { OrderAction } from "}<span className="tok-str">'order-ui'</span></>,
      <span className="tok-tag">&lt;/script&gt;</span>,
      <span className="tok-tag">&lt;template&gt;</span>,
      <>{'  <'}<span className="tok-fn">OrderAction</span>{' />'}</>,
      <span className="tok-tag">&lt;/template&gt;</span>,
    ],
  },
] as const

function ProbeVIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 32 32" fill="none">
      <path d="m9.5 9.5 6.5 14 6.5-14M12 15h8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="15" r="2" fill="currentColor" />
    </svg>
  )
}

export function HomeStage({ zh }: { zh: boolean }) {
  const [activeIndex, setActiveIndex] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const active = cases[activeIndex]
  const filename = active.file.split('/').at(-1)

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % cases.length; break
      case 'ArrowLeft': next = (index + cases.length - 1) % cases.length; break
      case 'Home': next = 0; break
      case 'End': next = cases.length - 1; break
      default: return
    }
    event.preventDefault()
    setActiveIndex(next)
    tabs.current[next]?.focus()
  }

  return (
    <section className="home-stage" aria-label={zh ? '交互诊断示例' : 'Interactive diagnostic examples'}>
      <div className="stage-chrome">
        <div className="stage-brand">
          <span className="stage-probe" aria-hidden="true"><ProbeVIcon /></span>
          <span className="stage-label">{zh ? '诊断示例' : 'Sample findings'}</span>
        </div>
        <div className="stage-tabs" role="tablist" aria-label={zh ? '切换工作区包' : 'Select workspace package'}>
          {cases.map((item, index) => {
            const selected = index === activeIndex
            return (
              <button
                key={item.id}
                id={`stage-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="diagnostic-example"
                tabIndex={selected ? 0 : -1}
                className="stage-tab"
                ref={node => { tabs.current[index] = node }}
                onClick={() => setActiveIndex(index)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                <span className="stage-tab-dot" aria-hidden="true" />
                <span className="stage-tab-pkg">{item.pkg}</span>
                <span className="stage-tab-ver">{item.vueVersion}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div
        id="diagnostic-example"
        role="tabpanel"
        aria-labelledby={`stage-tab-${active.id}`}
        className="stage-body"
      >
        <div className="stage-filebar">
          <span className="stage-filepath">{active.pkg}/{active.file}</span>
          <span className="stage-deps">{zh ? '已安装' : 'Installed'} <code>{active.dependency}</code></span>
        </div>

        <div key={active.id} className="stage-code" aria-label={zh ? '示例代码' : 'Example code'}>
          {active.lines.map((line, i) => (
            <div
              key={i}
              className="stage-line"
              data-hit={i + 1 === active.line ? 'error' : undefined}
            >
              <span className="stage-gutter" aria-hidden="true">
                {i + 1 === active.line ? (
                  <span className="stage-reticle">
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                      <path d="M2 2.5 6 10l4-7.5M3.5 5.5h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                ) : null}
                <span className="stage-ln">{i + 1}</span>
              </span>
              <code className="stage-src">{line}</code>
            </div>
          ))}
        </div>

        <div className="stage-caliper" data-severity="error">
          <div className="stage-caliper-head">
            <span className="stage-sev" data-severity="error">{zh ? '错误' : 'Error'}</span>
            <code className="stage-rule">{active.rule}</code>
            <span className="stage-loc">{filename}:{active.line}</span>
          </div>
          <p className="stage-verdict">{zh ? active.verdict.zh : active.verdict.en}</p>
        </div>
      </div>
    </section>
  )
}
