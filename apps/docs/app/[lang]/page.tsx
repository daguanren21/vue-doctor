import Link from 'next/link'
import { HomeLayout } from 'fumadocs-ui/layouts/home'
import { HomeCommand } from '@/components/home-command'
import { HomeStage } from '@/components/home-stage'
import { WorkflowFilm } from '@/components/workflow-film'
import { HomeHeader } from '@/components/site-header'
import { baseOptions } from '@/lib/layout'

function PillarIcon({ kind }: { kind: 'contract' | 'coverage' | 'verify' }) {
  if (kind === 'contract') {
    return (
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="m6.5 6.5 5.5 11.5 5.5-11.5M9 11.5h6" />
        <circle cx="12" cy="11.5" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (kind === 'coverage') {
    return (
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
        <path d="M8 9.5h8M8 14h4.5" />
        <circle cx="16" cy="14" r="1.25" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 12a7.5 7.5 0 0 1 13.1-5" />
      <path d="M19.5 12a7.5 7.5 0 0 1-13.1 5" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export default async function Home({ params }: PageProps<'/[lang]'>) {
  const { lang } = await params
  const zh = lang === 'zh-CN'
  const docs = `/${lang}/docs`
  const npmVersion = process.env.DOCS_NPM_VERSION
  const npmUrl = 'https://www.npmjs.com/package/@daguanren21/vue-doctor'
  const links = [
    { text: zh ? '简介' : 'Overview', url: docs },
    { text: 'Inspector', url: `${docs}/inspector` },
    { text: zh ? '规则' : 'Rules', url: `${docs}/rules` },
    { text: 'MCP', url: `${docs}/mcp` },
    { text: zh ? '报告与 API' : 'Reports & API', url: `${docs}/reports` },
  ]

  const pillars = [
    {
      slug: 'rules',
      index: '01',
      icon: 'contract' as const,
      title: zh ? '按应用检查版本' : 'Check the installed version',
      body: zh ? 'Vue 2.7 和 Vue 3 可以在同一仓库里，规则按各自的版本执行。' : 'Check Vue 2.7 and Vue 3 apps in one repository against their own runtimes.',
    },
    {
      slug: 'reports',
      index: '02',
      icon: 'coverage' as const,
      title: zh ? '知道哪些没查到' : 'See what wasn’t checked',
      body: zh ? '文件读不到、组件定义缺失，报告会写明原因。' : 'Unreadable files and missing component definitions are reported as gaps, not passes.',
    },
    {
      slug: 'mcp',
      index: '03',
      icon: 'verify' as const,
      title: zh ? '只交给 Agent 选中的问题' : 'Choose what the agent fixes',
      body: zh ? '在 Inspector 确认后才发送，改完用同一条规则复查。' : 'Send the findings you approve, then rescan the changed code.',
    },
  ]

  return (
    <HomeLayout {...baseOptions(lang)} links={links} slots={{ header: HomeHeader }}>
      <div className="home-canvas">
        <div className="home-atmosphere" aria-hidden="true" />
        <main className="docs-home">
          <section className="home-hero">
            <div className="home-hero-copy">
              <p className="home-meta">
                <span className="home-meta-mark" aria-hidden="true">
                  <svg viewBox="0 0 32 32" width="14" height="14" fill="none">
                    <path d="m9.5 9.5 6.5 14 6.5-14M12 15h8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="16" cy="15" r="2" fill="currentColor" />
                  </svg>
                </span>
                <span>Vue 2.7 &amp; Vue 3</span>
                <a href={npmVersion ? `${npmUrl}/v/${npmVersion}` : npmUrl}>{npmVersion ? `npm v${npmVersion}` : 'npm'}</a>
              </p>

              <h1>
                {zh ? (
                  <>
                    你的 Vue 版本，<br />
                    <span>能用这行代码吗？</span>
                  </>
                ) : (
                  <>
                    Will this line run<br />
                    <span>on your Vue version?</span>
                  </>
                )}
              </h1>

              <p className="home-lead">
                {zh
                  ? 'Vue Doctor 对照已安装的 Vue 和组件库，找出不支持的 API 和漏传的 prop，指出要改的那一行。'
                  : 'Find unsupported APIs and missing props against the Vue and UI libraries you actually use. See the line to change.'}
              </p>

              <div className="home-actions">
                <Link className="home-btn-primary" href={`${docs}/quickstart`}>
                  {zh ? '快速上手' : 'Quick start'}
                  <span aria-hidden="true">→</span>
                </Link>
                <Link className="home-btn-secondary" href={docs}>
                  {zh ? '文档介绍' : 'Introduction'}
                </Link>
              </div>

              <HomeCommand zh={zh} />
              <WorkflowFilm lang={lang} />
            </div>

            <div className="home-hero-visual">
              <HomeStage zh={zh} />
            </div>
          </section>

          <section className="home-pillars" aria-label={zh ? '核心能力' : 'Core capabilities'}>
            {pillars.map(item => (
              <Link className="home-pillar" key={item.slug} href={`${docs}/${item.slug}`}>
                <div className="home-pillar-top">
                  <span className="home-pillar-icon"><PillarIcon kind={item.icon} /></span>
                  <span className="home-pillar-idx">{item.index}</span>
                </div>
                <h2>
                  {item.title}
                  <span aria-hidden="true">→</span>
                </h2>
                <p>{item.body}</p>
              </Link>
            ))}
          </section>
        </main>
      </div>
    </HomeLayout>
  )
}
