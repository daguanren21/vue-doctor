import type { SFCTemplateBlock } from '@vue/compiler-sfc'
import { parse } from 'espree'
import type { AST } from 'vue-eslint-parser'

type Child = NonNullable<SFCTemplateBlock['ast']>['children'][number]
type Element = Extract<Child, { type: 1 }>
type Prop = Element['props'][number]

// Only the scanner consumes this view. Compiler positions are already file-relative;
// expression ranges index the synthetic template string used by source extraction.
function location({ start }: Child['loc']) {
  return { start: { line: start.line, column: start.column - 1 } }
}

// A lone pipe can be a Vue filter, and an ampersand can start an entity.
// Only paired logical operators may bypass the template parser.
const needsTemplateGrammar = /(?<!\|)\|(?!\|)|(?<!&)&(?!&)|\|{3}|&{3}|&(?:#|[a-zA-Z]\w*;)/

function expression(node: { content: string; loc: Child['loc'] }, offset: number) {
  const text = node.content
  if (!text || /<|\/\*|\/\//.test(text) || node.loc.source !== text) return
  // Parse the expression, not the markup. A call wrapper matches Vue's grammar
  // for object literals and disallows statement lists and empty expressions.
  const program = parse(`0(${text})`, { ecmaVersion: 'latest', sourceType: 'module', range: true })
  const statement = program.body[0]
  if (program.body.length !== 1 || statement?.type !== 'ExpressionStatement' || statement.expression.type !== 'CallExpression') return
  const args = statement.expression.arguments
  const value = args[0]
  if (args.length !== 1 || !value?.range || value.type === 'SpreadElement') return
  const shift = node.loc.start.offset - offset + '<template>'.length - 2
  value.range = [value.range[0] + shift, value.range[1] + shift]
  return value
}

type Alias = { type: 'Identifier'; name: string }

function attribute(prop: Prop, offset: number) {
  const loc = location(prop.loc)
  if (prop.type === 6) {
    if (!/^[a-zA-Z_][\w:-]*$/.test(prop.name) || /^v-/i.test(prop.name)) return
    const raw = prop.value?.loc.source
    if (raw && !/^(?:"[^"\r\n]*"|'[^'\r\n]*')$/.test(raw)) return
    return { type: 'VAttribute', directive: false, loc, key: { name: prop.name.toLowerCase(), loc },
      value: raw ? { type: 'VLiteral', value: raw.slice(1, -1) } : null }
  }
  if (prop.modifiers.length || !prop.rawName || !/^(?:[:@][\w-]+|v-(?:if|else-if|show|html|text|model|bind|on)(?::[\w-]+)?)$/.test(prop.rawName)) return
  if (prop.exp?.type !== 4 || (prop.arg && (prop.arg.type !== 4 || !prop.arg.isStatic))) return
  if (prop.name === 'on' && !/^[a-zA-Z_$][\w$]*(?:\.[\w$]+)*$/.test(prop.exp.content)) return
  let parsed
  try {
    parsed = expression(prop.exp, offset)
  } catch (error) {
    if (error instanceof SyntaxError) return
    throw error
  }
  if (!parsed) return
  if (prop.name === 'on' && parsed.type !== 'Identifier' && parsed.type !== 'MemberExpression') return
  const argument = prop.arg ? { name: prop.arg.content.toLowerCase(), rawName: prop.arg.content } : null
  return { type: 'VAttribute', directive: true, loc, key: { name: { name: prop.name }, argument, loc },
    value: { type: 'VExpressionContainer', expression: parsed } }
}

interface Fragment {
  attributes: unknown[]
  variables: { id: Alias }[]
  pending: { index: number; prop: Prop }[]
}

// Batch the exceptional attributes in one parser invocation. Keep attributes
// from the same element together so Vue owns alias and slot binding semantics.
function restoreFragments(fragments: Fragment[], offset: number, parseFragment: (text: string) => AST.VElement | undefined) {
  const markup = fragments.map(({ pending }) =>
    `<x ${pending.map(({ prop }) => prop.loc.source).join(' ')}></x>`
  ).join('')
  const body = parseFragment(markup)
  if (!body || body.children.length !== fragments.length) return false
  for (const [i, fragment] of fragments.entries()) {
    const node = body.children[i]
    if (node?.type !== 'VElement' || node.startTag.attributes.length !== fragment.pending.length) return false
    for (const variable of node.variables) {
      fragment.variables.push({ id: { type: 'Identifier', name: variable.id.name } })
    }
    for (const [j, { index, prop }] of fragment.pending.entries()) {
      const attr = node.startTag.attributes[j]!
      const loc = location(prop.loc)
      // Keep the entire expression tree in one coordinate space. Moving only
      // the root breaks lexical scope checks for inline handler parameters.
      const expressionOffset = prop.loc.start.offset - offset + '<template>'.length - attr.range[0]
      fragment.attributes[index] = {
        type: 'VAttribute', directive: attr.directive, loc, expressionOffset,
        key: { ...attr.key, loc }, value: attr.value
      }
    }
  }
  return true
}

function children(nodes: readonly Child[], offset: number, fragments: Fragment[]): unknown[] | undefined {
  const result: unknown[] = []
  for (const node of nodes) {
    if (node.type === 3) {
      // vue-eslint-parser keeps comments out of element children. Recover
      // malformed delimiters there instead of silently dropping diagnostics.
      const raw = node.loc.source
      if (!raw.startsWith('<!--') || !raw.endsWith('-->') || raw.length < 7
        || /^<!---?>/.test(raw) || raw.includes('<!--', 4) || raw.includes('--!>')) return
      continue
    }
    const loc = location(node.loc)
    if (node.type === 2) {
      if (node.loc.source.includes('&')) return
      result.push({ type: 'VText', value: node.content, loc })
    } else if (node.type === 5 && node.content.type === 4) {
      if (needsTemplateGrammar.test(node.content.loc.source)) return
      const parsed = expression(node.content, offset)
      if (!parsed) return
      result.push({ type: 'VExpressionContainer', expression: parsed, loc })
    } else if (node.type === 1 && node.ns === 0) {
      if (/^(?:script|style|textarea|title|pre|p|li|table|select)\b/i.test(node.tag)) return
      const attributes: unknown[] = []
      const variables: { id: Alias }[] = []
      let fragment: Fragment | undefined
      for (const prop of node.props) {
        // Hydration diagnostics inspect the source around the attribute range.
        if (prop.type === 6 && prop.name.toLowerCase() === 'data-allow-mismatch') return
        if (prop.type === 6 ? prop.loc.source.includes('&') : needsTemplateGrammar.test(prop.loc.source)) return
        const projected = attribute(prop, offset)
        if (!projected) {
          if (!fragment) {
            fragment = { attributes, variables, pending: [] }
            fragments.push(fragment)
          }
          fragment.pending.push({ index: attributes.length, prop })
        }
        attributes.push(projected)
      }
      const nested = children(node.children, offset, fragments)
      if (!nested) return
      result.push({ type: 'VElement', name: node.tag.toLowerCase(), rawName: node.tag, loc,
        startTag: { attributes, selfClosing: !!node.isSelfClosing }, variables, children: nested })
    } else return
  }
  return result
}

export function compilerTemplate(block: SFCTemplateBlock, parseFragment: (text: string) => AST.VElement | undefined) {
  // HTML recovery and v-pre can change the interpretation of a whole subtree.
  if (!block.ast || /\0|\sv-pre\b/i.test(block.content)) return
  // Compiler recovery can discard a stray void-element closing tag completely.
  if (/<\/(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(?=[\s/>])/i.test(block.content)) return
  try {
    const fragments: Fragment[] = []
    const offset = block.loc.start.offset
    const body = children(block.ast.children, offset, fragments)
    if (!body || (fragments.length && !restoreFragments(fragments, offset, parseFragment))) return
    return { templateBody: { type: 'VElement', name: 'template', rawName: 'template',
      loc: location(block.loc), startTag: { attributes: [] }, children: body } }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}
