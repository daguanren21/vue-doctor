import { createMDX } from 'fumadocs-mdx/next'

const basePath = process.env.DOCS_BASE_PATH ?? ''

export default createMDX()({
  output: 'export',
  trailingSlash: true,
  basePath,
  env: { DOCS_BASE_PATH: basePath }
})
