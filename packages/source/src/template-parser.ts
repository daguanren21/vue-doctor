import { parse, tokTypes, type ParserPlugin, type Token } from '@babel/parser'
import { analyze, Visitor, type GlobalScope, type ScopeManager, type Variable } from '@typescript-eslint/scope-manager'
import { visitorKeys } from '@typescript-eslint/visitor-keys'

type Program = GlobalScope['block']
let libraryBindings: ReadonlyMap<string, Variable> | undefined

const typescript: ParserPlugin[] = [['estree', { classFeatures: true }], 'typescript', 'decorators-legacy', 'decoratorAutoAccessors']
const tsx: ParserPlugin[] = [...typescript, 'jsx']

// These ECMAScript reserved words can also be identifier names (e.g. obj.static).
const reservedName = /^(?:enum|implements|interface|let|package|private|protected|public|static|yield)$/
type Lexeme = Omit<Token, 'type'> & { type: typeof tokTypes.name | string }
type LocatedToken = { type: string; range: [number, number]; loc: Token['loc'] }

/** Only tokens whose ESTree meaning depends on their AST context need a visit. */
class ContextualTokens extends Visitor {
  readonly byStart = new Map<number, LocatedToken>()
  private jsxDepth = 0

  override visit(node: Parameters<Visitor['visit']>[0]) {
    const jsx = node?.type === 'JSXElement' || node?.type === 'JSXFragment'
    if (jsx) this.jsxDepth++
    // TS-ESTree classifies property access names inside JSX (including braces) as JSX identifiers.
    if (this.jsxDepth && node?.type === 'MemberExpression' && !node.computed) {
      for (const part of [node.object, node.property]) {
        if (part.type === 'Identifier') this.byStart.get(part.range[0])!.type = 'JSXIdentifier'
      }
    }
    super.visit(node)
    if (jsx) this.jsxDepth--
  }

  constructor() {
    super({ visitChildrenEvenIfSelectorExists: true })
  }

  Identifier(node: { start: number }) {
    const token = this.byStart.get(node.start)
    if (token?.type === 'Keyword') token.type = 'Identifier'
  }

  JSXAttribute(node: { value: { start: number; type: string } | null }) {
    if (node.value?.type === 'Literal') {
      const token = this.byStart.get(node.value.start)
      if (token) token.type = 'JSXText'
    }
  }

  TemplateElement(node: LocatedToken & { start: number; end: number }) {
    // Babel omits the delimiters from quasi ranges; ESTree includes them.
    const token = this.byStart.get(node.start - 1)!
    node.range = [...token.range]
    node.start = token.range[0]
    node.end = token.range[1]
    node.loc = { ...token.loc }
  }
}

function parseFragment(source: string, sourceType: 'module' | 'script', jsx?: boolean, globalReturn?: boolean) {
  const file = parse(source, {
    sourceType, plugins: jsx ? tsx : typescript, allowReturnOutsideFunction: globalReturn,
    attachComment: false, ranges: true, tokens: true
  })
  const tokens = file.tokens!
  let contextual: ContextualTokens | undefined
  let sawJsx = false
  let count = 0
  for (const token of tokens as Lexeme[]) {
    const { type: kind, start, end } = token
    if (typeof kind === 'string' || kind === tokTypes.eof) continue // Comments are on file.comments.
    const raw = source.slice(start, end)
    let type: string
    if (kind.label === 'name') type = reservedName.test(raw) ? 'Keyword' : 'Identifier'
    else if (kind === tokTypes._true || kind === tokTypes._false) type = 'Boolean'
    else if (kind === tokTypes._null) type = 'Null'
    else if (kind.keyword) type = 'Keyword'
    else if (kind === tokTypes.num || kind === tokTypes.bigint) type = 'Numeric'
    else if (kind === tokTypes.string) type = 'String'
    else if (kind === tokTypes.regexp) type = 'RegularExpression'
    else if (kind === tokTypes.templateNonTail || kind === tokTypes.templateTail) type = 'Template'
    else if (kind === tokTypes.privateName) type = 'PrivateIdentifier'
    else if (kind === tokTypes.jsxName) type = 'JSXIdentifier'
    else if (kind === tokTypes.jsxText) type = 'JSXText'
    else type = 'Punctuator'

    if (kind === tokTypes.jsxTagStart) sawJsx = true
    if (kind === tokTypes.regexp) Object.assign(token, { regex: token.value })
    const formatted = Object.assign(token, {
      type, range: [start, end] as [number, number], value: kind === tokTypes.privateName ? raw.slice(1) : raw
    })
    tokens[count++] = formatted
    if (type === 'Template' || type === 'Keyword' && kind.label === 'name' || sawJsx && (type === 'String' || type === 'Identifier')) {
      (contextual ??= new ContextualTokens()).byStart.set(start, formatted)
    }
  }
  tokens.length = count
  const comments = file.comments!
  for (const comment of comments) {
    Object.assign(comment, { type: comment.type === 'CommentBlock' ? 'Block' : 'Line', range: [comment.start, comment.end] })
  }
  // Babel's public AST types describe its native grammar, not its `estree` plugin.
  const ast = Object.assign(file.program, { tokens, comments }) as unknown as Program
  contextual?.visit(ast)
  return ast
}

interface FragmentOptions {
  sourceType?: 'module' | 'script'
  ecmaFeatures?: { jsx?: boolean; globalReturn?: boolean }
}

/** Oxc lacks the token stream Vue needs to splice fragments into its HTML AST (oxc-project/oxc#30996). */
export const templateParser = {
  parseForESLint(source: string, { sourceType = 'script', ecmaFeatures }: FragmentOptions): {
    ast: Program
    scopeManager: ScopeManager
    visitorKeys: typeof visitorKeys
  } {
    const ast = parseFragment(source, sourceType, ecmaFeatures?.jsx, ecmaFeatures?.globalReturn)
    const scopeManager = analyze(ast, { sourceType, globalReturn: ecmaFeatures?.globalReturn, lib: [] })
    const scope = scopeManager.globalScope!
    if (scope.through.length) {
      libraryBindings ??= analyze(parse('', { sourceType }).program as unknown as Program, { sourceType }).globalScope!.set
      // Only unresolved references reach here. Match the library binding in the correct namespace.
      scope.through = scope.through.filter(reference => {
        const binding = libraryBindings!.get(reference.identifier.name)
        return !binding || !(reference.isTypeReference && binding.isTypeVariable
          || reference.isValueReference && binding.isValueVariable)
      })
    }
    return { ast, scopeManager, visitorKeys }
  }
}
