import { defineI18n } from 'fumadocs-core/i18n'
import { uiTranslations } from 'fumadocs-ui/i18n'
import { zhCN } from '@fumadocs/language/zh-cn'

export const i18n = defineI18n({ defaultLanguage: 'en', languages: ['en', 'zh-CN'] })
export const translations = i18n.translations().extend(uiTranslations()).preset('zh-CN', zhCN())
