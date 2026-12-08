import { createRequire } from 'node:module'
import type * as TypeScriptParser from '@typescript-eslint/parser'

const require = createRequire(import.meta.url)
let parser: typeof TypeScriptParser | undefined

export function getTypeScriptParser(): typeof TypeScriptParser {
  return parser ??= require('@typescript-eslint/parser')
}
