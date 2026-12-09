import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'

export function baseOptions(lang: string): BaseLayoutProps {
  return {
    i18n: false,
    themeSwitch: { enabled: false },
    nav: { title: <>
      <span className="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
          <path d="m9.5 9.5 6.5 14 6.5-14M12 15h8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="16" cy="15" r="1.85" fill="currentColor" />
        </svg>
      </span>
      Vue Doctor
    </>, url: `/${lang}` },
  }
}
