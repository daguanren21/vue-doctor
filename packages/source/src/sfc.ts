import type * as TypeScriptParser from '@typescript-eslint/parser'
import { parse as parseSfcDescriptor, parseCache, type SFCDescriptor, type SFCParseResult } from '@vue/compiler-sfc'
import { parse as parseJavaScript, parseForESLint } from 'vue-eslint-parser'
import { templateParser } from './template-parser.js'
import { getTypeScriptParser } from './typescript-parser.js'
import { parse as parseExpressionScript, VisitorKeys } from 'espree'
import { parseNativeScript } from './native-script.js'
import { compilerTemplate } from './compiler-template.js'
import type {
  ParsedVueDocument,
  ParsedVueSource,
  SourceBlockKind,
  SourceBlockResult,
  SourceDocumentBlock
} from './types.js'

export const vueParsers: {
  js: string
  jsx: string
  readonly ts: typeof TypeScriptParser
  readonly tsx: typeof TypeScriptParser
  '<template>': typeof templateParser
} = {
  js: 'espree',
  jsx: 'espree',
  get ts() { return getTypeScriptParser() },
  get tsx() { return getTypeScriptParser() },
  '<template>': templateParser
}

interface ParsedBlock {
  result: SourceBlockResult
  ast?: unknown
  source?: string
  /** Offset in the original block content, excluding synthetic parser wrappers. */
  errorOffset?: number
}

interface ParsedScripts {
  sfc?: SFCParseResult
  script: ParsedBlock
  scriptSetup: ParsedBlock
  scriptPrograms: unknown[]
}

/** With source maps disabled, sourceRoot only separates our transient entries
 * from normal compiler consumers. Locate the result by identity, never by
 * reconstructing Vue's private cache key or clearing a host's entire cache. */
export function parseAnalysisDescriptor(source: string, file: string): SFCParseResult {
  const result = parseSfcDescriptor(source, {
    filename: file, ignoreEmpty: false, sourceMap: false, sourceRoot: 'vue-doctor://analysis',
    // Production builds otherwise discard comments before we can check recovery.
    templateParseOptions: { comments: true }
  })
  for (const [key, entry] of parseCache) {
    if (entry !== result) continue
    parseCache.delete(key)
    break
  }
  return result
}

/** One generation only. A descriptor from a different read must never supply script locations. */
export class VueScriptHandoff {
  constructor(readonly scope: 'full' | 'syntax-only' = 'full') {}
  readonly #entries = new Map<string, { source: string; scripts: ParsedScripts }>()
  #remaining = 1024 * 1024

  remember(file: string, source: string, scripts: ParsedScripts): void {
    if (this.#entries.size >= 128 || source.length > this.#remaining) return
    this.#entries.set(file, { source, scripts })
    this.#remaining -= source.length
  }

  has(file: string): boolean {
    return this.#entries.has(file)
  }

  take(file: string, source: string): ParsedScripts | undefined {
    const entry = this.#entries.get(file)
    this.#entries.delete(file)
    return entry?.source === source ? entry.scripts : undefined
  }

  discard(file: string): void {
    this.#entries.delete(file)
  }

  clear(): void {
    this.#entries.clear()
  }
}

export function parseVueSource(
  source: string,
  file: string,
  handoff?: VueScriptHandoff,
  templateScope: 'full' | 'syntax-only' = 'full'
): ParsedVueSource {
  const retained = handoff?.take(file, source)
  const { descriptor, errors } = retained?.sfc ?? parseAnalysisDescriptor(source, file)
  const { failures: descriptorFailures, blocksByError } = collectDescriptorFailures(errors, source)
  const block = descriptor.template
  const projected = templateScope === 'syntax-only' && !errors.length && block && !block.src && !block.lang
    ? compilerTemplate(block, parseTemplateFragment)
    : undefined
  const template: ParsedBlock = projected
    ? { result: blockResult('template', 'available'), ast: projected, source: `<template>${block!.content}</template>` }
    : withDescriptorFailure(
        'template',
        parseTemplateBlock(block?.content, block?.lang, block?.src, templateScope),
        descriptorFailures
      )
  const { script, scriptSetup, scriptPrograms } = retained ?? parseScripts(descriptor, source, file, descriptorFailures, templateScope)


  const parsedBlocks = [template, script, scriptSetup]
  return {
    blocks: parsedBlocks.map(block => block.result),
    ...(template.ast
      ? {
          templateAst: projected ?? remapTemplateLocations(template.ast, source, block?.loc.start.offset ?? 0, templateScope === 'full'),
          templateSource: template.source
        }
      : {}),
    scriptPrograms,
    document: createParsedVueDocument(descriptor, errors, parsedBlocks, blocksByError, source)
  }
}

/** Application context needs script facts, not template expressions or their remapped AST. */
export function parseVueScriptContext(source: string, file: string, handoff?: VueScriptHandoff) {
  const sfc = parseAnalysisDescriptor(source, file)
  const { failures } = collectDescriptorFailures(sfc.errors, source)
  const scripts = parseScripts(sfc.descriptor, source, file, failures, handoff?.scope ?? 'graph')
  handoff?.remember(file, source, { ...scripts, sfc })
  const { script, scriptSetup, scriptPrograms, offsets } = scripts
  return {
    scriptPrograms,
    offsets,
    errors: [script.result, scriptSetup.result]
      .filter(block => block.status === 'failed')
      .map(block => `${block.kind}: ${block.message ?? 'parse failed'}`)
  }
}

function parseScripts(
  descriptor: SFCDescriptor,
  source: string,
  file: string,
  failures: Map<SourceBlockKind, unknown>,
  mode: 'full' | 'syntax-only' | 'graph'
) {
  const script = withDescriptorFailure(
    'script',
    parseScriptBlock('script', descriptor.script?.content, descriptor.script?.lang, file, descriptor.script?.src, mode),
    failures
  )
  const scriptSetup = withDescriptorFailure(
    'script-setup',
    parseScriptBlock('script-setup', descriptor.scriptSetup?.content, descriptor.scriptSetup?.lang, file, descriptor.scriptSetup?.src, mode),
    failures
  )
  // Graph-only consumers need absolute offsets only for inline app IDs and
  // glob syntax. Leave all other ranges block-local instead of walking the AST.
  const scriptPrograms: unknown[] = []
  const offsets: number[] | undefined = mode === 'graph' ? [] : undefined
  function addProgram(block: ParsedBlock, offset: number) {
    if (!block.ast) return
    if (offsets) offsets.push(offset)
    else remapScriptLocations(block.ast, source, offset)
    scriptPrograms.push(block.ast)
  }
  addProgram(script, descriptor.script?.loc.start.offset ?? 0)
  addProgram(scriptSetup, descriptor.scriptSetup?.loc.start.offset ?? 0)
  return { script, scriptSetup, scriptPrograms, offsets }
}

function createParsedVueDocument(
  descriptor: SFCDescriptor,
  descriptorErrors: Array<unknown>,
  parsedBlocks: ParsedBlock[],
  blocksByError: ReadonlyMap<unknown, SourceBlockKind>,
  originalSource: string
): ParsedVueDocument {
  const blocks: SourceDocumentBlock[] = []
  const errors = descriptorErrors.map(sourceError)
  for (const block of [
    descriptor.template,
    descriptor.script,
    descriptor.scriptSetup,
    ...descriptor.styles,
    ...descriptor.customBlocks
  ]) {
    if (!block) continue
    const kind: SourceDocumentBlock['kind'] = block.type === 'template'
      || block.type === 'script'
      || block.type === 'style'
      ? block.type
      : 'document'
    const attributes: Record<string, string | boolean> = {}
    for (const [name, value] of Object.entries(block.attrs)) {
      if (value !== undefined) attributes[name] = value
    }
    blocks.push({
      kind,
      lang: block.lang ?? (kind === 'template'
        ? 'html'
        : kind === 'script'
          ? 'js'
          : kind === 'style'
            ? 'css'
            : block.type),
      content: block.content,
      start: block.loc.start.offset,
      end: block.loc.end.offset,
      loc: { line: block.loc.start.line, column: block.loc.start.column },
      attributes
    })
    if (block.src) {
      errors.push({
        message: `External ${block.type} source is unavailable: ${block.src}`,
        line: block.loc.start.line,
        column: block.loc.start.column
      })
    }
  }
  blocks.sort((left, right) => left.start - right.start)
  const descriptorMessages = new Set(errors.map(error => error.message))
  const toLocation = parsedBlocks.some(block => block.errorOffset !== undefined)
    ? createLocationResolver(originalSource)
    : undefined
  for (const parsed of parsedBlocks) {
    const block = parsed.result
    if (block.status !== 'failed' || !block.message) continue
    if (descriptorMessages.has(block.message)) continue
    const sourceBlock = block.kind === 'template'
      ? descriptor.template
      : block.kind === 'script'
        ? descriptor.script
        : descriptor.scriptSetup
    const position = sourceBlock && parsed.errorOffset !== undefined && toLocation
      ? toLocation(sourceBlock.loc.start.offset + parsed.errorOffset)
      : undefined
    errors.push({
      message: block.message,
      ...(position ? {
        line: position.line,
        column: position.column + 1
      } : sourceBlock ? {
        line: sourceBlock.loc.start.line,
        column: sourceBlock.loc.start.column
      } : {})
    })
  }
  const structuralFailures = descriptorErrors.map(error => {
    const block = blocksByError.get(error)
    return { ...sourceError(error), ...(block ? { block } : {}) }
  })
  return { blocks, errors, ...(structuralFailures.length ? { structuralFailures } : {}) }
}

function sourceError(error: unknown): ParsedVueDocument['errors'][number] {
  const detail = error as {
    message?: string
    lineNumber?: number
    column?: number
    loc?: { start?: { line?: number; column?: number } }
  }
  return {
    message: detail?.message ?? String(error),
    ...(detail?.loc?.start?.line !== undefined
      ? { line: detail.loc.start.line }
      : detail?.lineNumber !== undefined
        ? { line: detail.lineNumber }
        : {}),
    ...(detail?.loc?.start?.column !== undefined
      ? { column: detail.loc.start.column }
      : detail?.column !== undefined
        ? { column: detail.column + 1 }
        : {})
  }
}

function collectDescriptorFailures(errors: Array<unknown>, originalSource: string) {
  const failures = new Map<SourceBlockKind, unknown>()
  const blocksByError = new Map<unknown, SourceBlockKind>()
  for (const error of errors) {
    const typedError = error as { loc?: { source?: string; start?: { offset?: number } } } | undefined
    const source = typedError?.loc?.source || getErrorMessage(error)
    const match = source.match(/<\s*(template|script)(\s+setup)?\b/i) ?? inferBlockFromOffset(originalSource, typedError?.loc?.start?.offset)
    if (!match) {
      continue
    }
    const kind = match[1]?.toLowerCase() === 'template' ? 'template' : match[2] ? 'script-setup' : 'script'
    failures.set(kind, error)
    blocksByError.set(error, kind)
  }
  return { failures, blocksByError }
}

function inferBlockFromOffset(source: string, offset: number | undefined) {
  if (offset === undefined) return undefined
  const tags = [...source.matchAll(/<\s*(template|script)(?:\s+setup)?\b/gi)]
    .map((match) => ({ match, offset: match.index ?? 0 }))
  const nearest = tags.sort((left, right) => Math.abs(left.offset - offset) - Math.abs(right.offset - offset))[0]
  if (!nearest) return undefined
  const match = nearest.match
  return [match[0], match[1], match[0].includes('setup') ? 'setup' : undefined] as RegExpMatchArray
}

function withDescriptorFailure<T extends ParsedBlock>(
  kind: SourceBlockKind,
  parsed: T,
  failures: Map<SourceBlockKind, unknown>
): T {
  const failure = failures.get(kind)
  if (failure === undefined) {
    return parsed
  }
  const { ast: _ast, errorOffset: _errorOffset, ...withoutAst } = parsed
  return {
    ...withoutAst,
    result: blockResult(kind, 'failed', parsed.result.lang, failure)
  } as T
}

// Vue consumes tokens and comments even for synthetic directive wrappers.
const expressionOptions = {
  sourceType: 'module', ecmaVersion: 'latest', range: true, loc: true, tokens: true, comment: true
} as const

const syntaxTemplateParser = {
  parseForESLint(code: string, options: TypeScriptParser.ParserOptions) {
    // JS and TS can both accept f<T>(x) but build different trees. Keep
    // angle-bracket fragments on the TS parser, including decoded entities.
    if (!code.includes('<')) {
      try {
        return { ast: parseExpressionScript(code, expressionOptions), visitorKeys: VisitorKeys }
      } catch (error) {
        // Type annotations, assertions and invalid JS all need the original
        // parser's grammar, recovery and error offsets.
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    return getTypeScriptParser().parseForESLint(code, options)
  }
}

const syntaxParsers = {
  js: 'espree', jsx: 'espree',
  get ts() { return getTypeScriptParser() },
  get tsx() { return getTypeScriptParser() },
  '<template>': syntaxTemplateParser
}

function parseTemplateFragment(text: string) {
  const fragment = parseTemplateBlock(text, undefined, undefined, 'syntax-only')
  return (fragment.ast as ReturnType<typeof parseForESLint>['ast'] | undefined)?.templateBody
}

function parseTemplateBlock(
  content: string | undefined,
  lang: string | undefined,
  src: string | undefined,
  scope: 'full' | 'syntax-only'
): ParsedBlock {
  if (src) return { result: blockResult('template', 'failed', lang, `External template source is unavailable: ${src}`) }
  if (content === undefined) {
    return { result: blockResult('template', 'absent') }
  }

  if (lang && !['html', 'vue'].includes(lang)) {
    return { result: blockResult('template', 'failed', lang, `Unsupported Vue template language: ${lang}`) }
  }

  try {
    const source = `<template>${content}</template>`
    const parsed = parseForESLint(source, {
      // The runner discards the AST. Public AST consumers need standard globals
      // excluded from VExpressionContainer.references.
      ...(scope === 'syntax-only' ? { lib: [] } : {}),
      sourceType: 'module',
      ecmaVersion: 'latest',
      ecmaFeatures: { jsx: true },
      parser: scope === 'syntax-only' ? syntaxParsers : vueParsers
    })
    const templateErrors = ((parsed.ast.templateBody as { errors?: unknown[] } | undefined)?.errors ?? [])
      .filter((error) => !isValidVueRecovery(error, source))
    if (templateErrors.length > 0) {
      throw templateErrors[0]
    }
    return {
      result: blockResult('template', 'available', lang),
      ast: parsed.ast,
      source
    }
  } catch (error) {
    return {
      result: blockResult('template', 'failed', lang, error),
      errorOffset: parserErrorOffset(error, content.length, '<template>'.length)
    }
  }
}

function isValidVueRecovery(error: unknown, source: string) {
  if (!error || typeof error !== 'object' || !('code' in error)) return false
  if (error.code === 'non-void-html-element-start-tag-with-trailing-solidus') return true
  // Vue treats a literal "<" as text; malformed "</" instead recovers as a bogus comment.
  return error.code === 'invalid-first-character-of-tag-name'
    && 'index' in error && typeof error.index === 'number'
    && source[error.index - 1] === '<'
}

function parseScriptBlock(
  kind: Exclude<SourceBlockKind, 'template'>,
  content: string | undefined,
  lang: string | undefined,
  file: string,
  src: string | undefined,
  mode: 'full' | 'syntax-only' | 'graph'
): ParsedBlock {
  if (src) return { result: blockResult(kind, 'failed', lang, `External script source is unavailable: ${src}`) }
  if (content === undefined) {
    return { result: blockResult(kind, 'absent') }
  }

  if (lang && !['js', 'jsx', 'ts', 'tsx'].includes(lang)) {
    return { result: blockResult(kind, 'failed', lang, `Unsupported Vue script language: ${lang}`) }
  }

  try {
    const typescript = lang === 'ts' || lang === 'tsx'
    // Espree rejects decorators in JavaScript, while Oxc accepts them.
    // Keep the host grammar for those blocks and for public token streams.
    const native = mode === 'full' || (!typescript && /@|^\s*</u.test(content))
      ? undefined
      : parseNativeScript(file, content, typescript ? lang : 'jsx')
    const ast = native ?? (typescript
      ? getTypeScriptParser().parse(content, {
          // Only script ASTs discard the scope manager; template references need globals.
          lib: [],
          sourceType: 'module',
          ecmaVersion: 'latest',
          filePath: scriptFilePath(file, lang),
          ecmaFeatures: { jsx: lang === 'tsx' }
        })
      : parseJavaScriptBlock(content, mode))
    return {
      result: blockResult(kind, 'available', lang),
      ast
    }
  } catch (error) {
    return {
      result: blockResult(kind, 'failed', lang, error),
      errorOffset: parserErrorOffset(error, content.length)
    }
  }
}

function parserErrorOffset(error: unknown, contentLength: number, prefixLength = 0): number | undefined {
  const index = (error as { index?: unknown } | undefined)?.index
  return typeof index === 'number' && Number.isFinite(index)
    ? Math.min(contentLength, Math.max(0, index - prefixLength))
    : undefined
}

function parseJavaScriptBlock(content: string, mode: 'full' | 'syntax-only' | 'graph') {
  // Only public AST consumers need lexical metadata. Graph extraction
  // reads ranges, while source diagnostics also need line/column locations.
  const full = mode === 'full' || /^\s*</u.test(content)
  return parseJavaScript(content, {
    tokens: full,
    comment: full,
    loc: full || mode !== 'graph',
    range: true,
    sourceType: 'module',
    ecmaVersion: 'latest',
    ecmaFeatures: { jsx: true }
  })
}

function createLocationResolver(source: string) {
  const lineStarts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') lineStarts.push(index + 1)
  }
  return (offset: number) => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >>> 1
      if (lineStarts[middle]! <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: offset - lineStarts[low]! }
  }
}

function remapTemplateLocations(ast: unknown, originalSource: string, contentOffset: number, fullLocations: boolean) {
  const syntheticPrefixLength = '<template>'.length
  const toLocation = createLocationResolver(originalSource)
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    const node = value as { range?: [number, number]; loc?: { start: { line: number; column: number }; end: { line: number; column: number } }; parent?: unknown }
    if (node.range && node.loc) {
      const startOffset = contentOffset + Math.max(0, node.range[0] - syntheticPrefixLength)
      const endOffset = contentOffset + Math.max(0, node.range[1] - syntheticPrefixLength)
      node.loc = { start: toLocation(startOffset), end: toLocation(endOffset) }
    }
    for (const key in node) {
      if (key === 'parent' || key === 'range' || key === 'loc' || !Object.hasOwn(node, key)) continue
      if (!fullLocations && (key === 'tokens' || key === 'comments')) continue
      visit((node as Record<string, unknown>)[key])
    }
  }
  visit(ast)
  return ast
}

function remapScriptLocations(ast: unknown, originalSource: string, contentOffset: number): void {
  const toLocation = createLocationResolver(originalSource)
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    const node = value as {
      range?: [number, number]
      loc?: {
        start: { line: number; column: number }
        end: { line: number; column: number }
      }
      parent?: unknown
    }
    // Native ESTree nodes supply UTF-16 ranges without loc objects.
    if (node.range) {
      const startOffset = contentOffset + node.range[0]
      const endOffset = contentOffset + node.range[1]
      node.range = [startOffset, endOffset]
      node.loc = { start: toLocation(startOffset), end: toLocation(endOffset) }
    }
    for (const key in node) {
      if (key === 'parent' || key === 'range' || key === 'loc' || !Object.hasOwn(node, key)) continue
      visit((node as Record<string, unknown>)[key])
    }
  }
  visit(ast)
}

function scriptFilePath(file: string, lang: string | undefined) {
  const extension = lang === 'tsx' ? '.tsx' : lang === 'jsx' ? '.jsx' : lang === 'ts' ? '.ts' : '.js'
  return file.replace(/\.vue$/i, extension)
}

function blockResult(
  kind: SourceBlockKind,
  status: SourceBlockResult['status'],
  lang?: string,
  error?: unknown
): SourceBlockResult {
  return {
    kind,
    status,
    ...(lang ? { lang } : {}),
    ...(error === undefined ? {} : { message: getErrorMessage(error) })
  }
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
