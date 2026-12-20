type AstNode = {
  type?: string
  name?: string
  value?: unknown
  source?: AstNode
  importKind?: string
  kind?: string
  range?: [number, number]
  body?: AstNode | AstNode[]
  params?: AstNode[]
  id?: AstNode
  local?: AstNode
  imported?: AstNode
  specifiers?: AstNode[]
  declarations?: AstNode[]
  members?: AstNode[]
  param?: AstNode
  key?: AstNode
  argument?: AstNode
  left?: AstNode
  properties?: AstNode[]
  elements?: Array<AstNode | null>
  parent?: AstNode
  [key: string]: unknown
}

export type LexicalBindingKind =
  | 'class'
  | 'enum'
  | 'function'
  | 'import'
  | 'namespace'
  | 'parameter'
  | 'variable'

export interface LexicalBindingFact {
  name: string
  kind: LexicalBindingKind
  /** Module specifier for import bindings. */
  source?: string
  /** Exported name, `default`, or `*` for namespace imports. */
  imported?: string
}

export interface LexicalScopeFact {
  parent?: number
  range: [number, number]
  bindings: LexicalBindingFact[]
}

/** Serializable lexical/import facts derived only from an ESTree-compatible AST. */
export interface ScriptBindingFacts {
  scopes: LexicalScopeFact[]
}

/**
 * Collects module imports and runtime lexical bindings without retaining AST nodes.
 * The result is safe to pass across workers or include in a cache value.
 */
export function collectScriptBindingFacts(program: unknown): ScriptBindingFacts {
  const root = asNode(program)
  if (!root) return { scopes: [] }

  const scopes: LexicalScopeFact[] = [{ range: nodeRange(root), bindings: [] }]

  const addBinding = (scope: number, binding: LexicalBindingFact): void => {
    const bindings = scopes[scope]?.bindings
    if (!bindings || bindings.some((candidate) => candidate.name === binding.name)) return
    bindings.push(binding)
  }

  const nearestFunctionScope = (scope: number): number => {
    let current: number | undefined = scope
    while (current !== undefined) {
      const marker = scopeKinds.get(current)
      if (marker === 'function' || marker === 'module' || marker === 'static') return current
      current = scopes[current]?.parent
    }
    return 0
  }

  const scopeKinds = new Map<number, 'block' | 'function' | 'module' | 'static'>([[0, 'module']])
  const createScope = (
    node: AstNode,
    parent: number,
    kind: 'block' | 'function' | 'static'
  ): number => {
    const index = scopes.push({ parent, range: nodeRange(node), bindings: [] }) - 1
    scopeKinds.set(index, kind)
    return index
  }

  const addPattern = (
    pattern: AstNode | undefined,
    scope: number,
    kind: Exclude<LexicalBindingKind, 'import'>
  ): void => {
    for (const name of patternNames(pattern)) addBinding(scope, { name, kind })
  }

  const walkChildren = (node: AstNode, scope: number): void => {
    for (const key in node) {
      if (SKIPPED_KEYS.has(key) || !Object.hasOwn(node, key)) continue
      const value = node[key]
      if (!value || typeof value !== 'object') continue
      if (Array.isArray(value)) {
        for (const child of value) {
          const childNode = asNode(child)
          if (childNode) walk(childNode, scope)
        }
      } else {
        const childNode = asNode(value)
        if (childNode) walk(childNode, scope)
      }
    }
  }

  const walk = (node: AstNode, scope: number): void => {
    if (node.type === 'ImportDeclaration') {
      const source = typeof node.source?.value === 'string' ? node.source.value : undefined
      if (!source || node.importKind === 'type') return
      for (const specifier of node.specifiers ?? []) {
        if (specifier.importKind === 'type' || !specifier.local?.name) continue
        const imported = importedName(specifier)
        addBinding(scope, {
          name: specifier.local.name,
          kind: 'import',
          source,
          ...(imported ? { imported } : {})
        })
      }
      return
    }

    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      if (node.type === 'FunctionDeclaration') addPattern(node.id, scope, 'function')
      const functionScope = createScope(node, scope, 'function')
      for (const parameter of node.params ?? []) addPattern(parameter, functionScope, 'parameter')
      if (node.type !== 'ArrowFunctionExpression') addPattern(node.id, functionScope, 'function')
      for (const parameter of node.params ?? []) walk(parameter, functionScope)
      const body = asNode(node.body)
      if (body?.type === 'BlockStatement' && node.params?.some(hasParameterExpression)) {
        // Default initializers close over parameters, never body-only var/function bindings.
        const bodyScope = createScope(body, functionScope, 'function')
        walkChildren(body, bodyScope)
      } else if (body) {
        walk(body, functionScope)
      }
      return
    }

    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.type === 'ClassDeclaration') addPattern(node.id, scope, 'class')
      const classScope = createScope(node, scope, 'block')
      addPattern(node.id, classScope, 'class')
      walkChildren(node, classScope)
      return
    }

    if (node.type === 'TSEnumDeclaration' || node.type === 'TSModuleDeclaration') {
      const kind = node.type === 'TSEnumDeclaration' ? 'enum' : 'namespace'
      addPattern(node.id, scope, kind)
      const declarationScope = createScope(node, scope, 'block')
      addPattern(node.id, declarationScope, kind)
      if (node.type === 'TSEnumDeclaration') {
        const enumBody = asNode(node.body)
        for (const member of enumBody?.members ?? []) {
          const name = member.id?.type === 'Identifier'
            ? member.id.name
            : typeof member.id?.value === 'string'
              ? member.id.value
              : undefined
          if (name) addBinding(declarationScope, { name, kind: 'enum' })
        }
      }
      walkChildren(node, declarationScope)
      return
    }

    if (node.type === 'VariableDeclaration') {
      const targetScope = node.kind === 'var' ? nearestFunctionScope(scope) : scope
      for (const declaration of node.declarations ?? []) {
        addPattern(declaration.id, targetScope, 'variable')
        walkChildren(declaration, scope)
      }
      return
    }

    if (node.type === 'CatchClause') {
      const catchScope = createScope(node, scope, 'block')
      addPattern(node.param, catchScope, 'parameter')
      walkChildren(node, catchScope)
      return
    }

    if (createsBlockScope(node)) {
      const blockScope = createScope(node, scope, node.type === 'StaticBlock' ? 'static' : 'block')
      walkChildren(node, blockScope)
      return
    }

    walkChildren(node, scope)
  }

  walkChildren(root, 0)
  return { scopes }
}

export function importedName(specifier: AstNode): string | undefined {
  if (specifier.type === 'ImportNamespaceSpecifier') return '*'
  if (specifier.type === 'ImportDefaultSpecifier') return 'default'
  return specifier.imported?.name
    ?? (typeof specifier.imported?.value === 'string' ? specifier.imported.value : undefined)
}

/** Returns the binding visible for an identifier at the node's start offset. */
export function resolveLexicalBinding(
  facts: ScriptBindingFacts,
  identifier: unknown
): LexicalBindingFact | undefined {
  const node = asNode(identifier)
  if (node?.type !== 'Identifier' || !node.name) return undefined
  const offset = node.range?.[0]
  if (offset === undefined) return undefined

  // Only compare depths when the same name is visible in more than one scope.
  // Equal depths retain the original scope order, including at range boundaries.
  let match: LexicalBindingFact | undefined
  let matchScope = -1
  for (let index = 0; index < facts.scopes.length; index++) {
    const scope = facts.scopes[index]!
    if (offset < scope.range[0] || offset > scope.range[1]) continue
    for (const binding of scope.bindings) {
      if (binding.name !== node.name) continue
      if (!match || scopeDepth(facts, index) > scopeDepth(facts, matchScope)) {
        match = binding
        matchScope = index
      }
      break
    }
  }
  return match
}

/** Resolves only bindings introduced by an ESM import declaration. */
export function resolveImportedBinding(
  facts: ScriptBindingFacts,
  identifier: unknown
): LexicalBindingFact | undefined {
  const binding = resolveLexicalBinding(facts, identifier)
  return binding?.kind === 'import' ? binding : undefined
}

/** True only when no import, parameter, or local declaration owns this identifier. */
export function isUnboundIdentifier(
  facts: ScriptBindingFacts,
  identifier: unknown
): boolean {
  const node = asNode(identifier)
  return node?.type === 'Identifier' && resolveLexicalBinding(facts, node) === undefined
}

const SKIPPED_KEYS = new Set(['parent', 'loc', 'range', 'tokens', 'comments'])

function createsBlockScope(node: AstNode): boolean {
  return node.type === 'BlockStatement'
    || node.type === 'ForStatement'
    || node.type === 'ForInStatement'
    || node.type === 'ForOfStatement'
    || node.type === 'SwitchStatement'
    || node.type === 'StaticBlock'
}

function patternNames(pattern: AstNode | undefined): string[] {
  if (!pattern) return []
  if (pattern.type === 'Identifier') return pattern.name ? [pattern.name] : []
  if (pattern.type === 'RestElement') return patternNames(pattern.argument)
  if (pattern.type === 'AssignmentPattern') return patternNames(pattern.left)
  if (pattern.type === 'TSParameterProperty') return patternNames(pattern.parameter as AstNode | undefined)
  if (pattern.type === 'ArrayPattern') {
    return (pattern.elements ?? []).flatMap((element) => patternNames(element ?? undefined))
  }
  if (pattern.type === 'ObjectPattern') {
    return (pattern.properties ?? []).flatMap((property) => {
      if (property.type === 'RestElement') return patternNames(property.argument)
      return patternNames(asNode(property.value) ?? property.argument)
    })
  }
  return []
}

function hasParameterExpression(pattern: AstNode): boolean {
  if (pattern.type === 'AssignmentPattern') return true
  if (pattern.type === 'RestElement') return Boolean(pattern.argument && hasParameterExpression(pattern.argument))
  if (pattern.type === 'TSParameterProperty') {
    const parameter = asNode(pattern.parameter)
    return Boolean(parameter && hasParameterExpression(parameter))
  }
  if (pattern.type === 'ArrayPattern') return (pattern.elements ?? []).some(element => element && hasParameterExpression(element))
  if (pattern.type === 'ObjectPattern') {
    return (pattern.properties ?? []).some(property => {
      if (property.type === 'RestElement') return Boolean(property.argument && hasParameterExpression(property.argument))
      const value = asNode(property.value)
      return Boolean(property.computed || (value && hasParameterExpression(value)))
    })
  }
  return false
}

function nodeRange(node: AstNode): [number, number] {
  return node.range ?? [0, Number.MAX_SAFE_INTEGER]
}

function scopeDepth(facts: ScriptBindingFacts, index: number): number {
  let depth = 0
  let current = facts.scopes[index]?.parent
  while (current !== undefined) {
    depth += 1
    current = facts.scopes[current]?.parent
  }
  return depth
}

function asNode(value: unknown): AstNode | undefined {
  return value && typeof value === 'object' && typeof (value as AstNode).type === 'string'
    ? value as AstNode
    : undefined
}
