import { createRequire } from 'node:module'
import type { ParserOptions } from 'oxc-parser'

const require = createRequire(import.meta.url)
let native: typeof import('oxc-parser') | null | undefined

/** Internal syntax consumers only. Public ASTs and error locations stay with
 * the original parsers. A platform without Oxc bindings can still scan. */
export function parseNativeScript(file: string, source: string, lang: ParserOptions['lang']) {
  if (native === undefined) {
    try {
      native = require('oxc-parser') as typeof import('oxc-parser')
    } catch (error) {
      if (!(error instanceof Error) || !/native binding|cannot find module/i.test(error.message)) throw error
      native = null
    }
  }
  if (!native) return undefined
  const parsed = native.parseSync(file, source, {
    lang, sourceType: 'module', range: true, preserveParens: false,
    showSemanticErrors: true, rawTransfer: native.rawTransferSupported()
  })
  return parsed.errors.length ? undefined : parsed.program
}
