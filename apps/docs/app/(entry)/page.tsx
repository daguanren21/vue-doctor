import { i18n } from '@/lib/i18n'
import { StaticRedirect } from '@/lib/static-redirect'

export default function Entry() {
  return <StaticRedirect to={`/${i18n.defaultLanguage}/`} />
}
