import { loader } from 'fumadocs-core/source'
import { defineDocs } from 'fumadocs-mdx/macro'
import { i18n } from './i18n'

const guides = defineDocs({ dir: 'content/generated', meta: { files: ['meta*.json'] } })
export const source = loader({ baseUrl: '/docs', i18n, source: guides.toFumadocsSource() })
