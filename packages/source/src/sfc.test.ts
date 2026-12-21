import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, test } from 'vitest'
import type { AST } from 'vue-eslint-parser'
import { parse as parseDescriptor, parseCache } from '@vue/compiler-sfc'
import { extractDoctorSuppressions } from './suppression.js'
import { analyzeProjectModuleContext, analyzeSourceText, parseVueSource, scanVueSourceUsage, VueScriptHandoff } from './index.js'

async function projectWithFile(content: string) {
  const root = await mkdtemp(join(tmpdir(), 'vue-doctor-sfc-'))
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/App.vue'), content, 'utf8')
  return root
}

describe('independent Vue SFC block analysis', () => {
  test('discards transient descriptors without evicting a host parse of the same source', () => {
    const file = 'HostOwned.vue'
    const source = '<template><div /></template>'
    const options = { filename: file, sourceMap: false, ignoreEmpty: false }
    const host = parseDescriptor(source, options)
    const handoff = new VueScriptHandoff()
    for (let i = 0; i < 8; i++) {
      const revision = i ? `${source}<!-- vue-doctor-disable-line example -- edit ${i} -->` : source
      analyzeProjectModuleContext(file, revision, { scriptHandoff: handoff })
      expect(parseVueSource(revision, file, handoff).blocks[0]?.status).toBe('available')
      extractDoctorSuppressions(file, revision)
    }
    expect([...parseCache.values()].filter(item => item.descriptor.filename === file)).toEqual([host])
    expect(parseDescriptor(source, options)).toBe(host)
  })

  test.each([
    '<Panel class="a   b" fooBar="yes" disabled :userId="row.id" @click="save"><button>{{ label }}</button></Panel>',
    '<Panel v-if="ok" v-model="state.value" :count="1 + 2"><Child v-html="html" /></Panel>',
    '<Panel v-for="(ok, i) in rows" :key="i" :active="ok"><Child :item="ok" /></Panel>',
    '<Panel @change="0" @save="save(row)" />',
    '<Panel @change="(v: number) => save(v)" @input="x => x" />',
    '<Panel v-for="row in rows" :value="row as Row" @click.stop="save(row)"><template #item="{ id }"><Child :id="id" /></template></Panel>',
    '<Panel :active="ok" @click.stop="save(ok); log($event)" id="after" @update:value="v => save(v)" />',
    '<Panel v-for="({ value: ok }, i) in rows" :key="i" @click="save(ok)"><Child :value="ok" /></Panel>',
    '<Panel><template #row="{ value: ok }"><Child :value="ok" @change="save(ok)" /></template></Panel>',
    '<Panel v-for="row in rows" :id="row.id"><template #default="{ value }">{{ value }}</template></Panel>',
    '<Panel :id="row.id | format" title="a &amp; b"/>',
    '<Panel :active="ok && ready || fallback" @click.stop="ok && save()">{{ ok || ready }}</Panel>',
    '<Panel :value="ok || row.id | format" />',
    '<Panel :active="ok &amp;&amp; ready" />',
    '<!-- hidden | & --><Panel v-if="ok"><!----><Child /></Panel><!-- between --><Panel v-else />',
    '<button><!-- ignored -->Label</button>',
    '<!-- <table> &amp; | --><Panel title="a &&amp; b" />',
    '<Panel v-for="row in rows" :active="ok && row.enabled"><!-- hidden --><template #item="{ id }"><Child :id="id || row.id" /></template></Panel>',
    '<Panel v-if="ready && ok"><!-- gap --></br></Panel>',
    '<!--><Panel />',
    '<!---><Panel />',
    '<!-- outer <!-- nested --><Panel />'
  ])('matches compiler and full-parser usage for %s', markup => {
    const source = `<script setup>const ok = true</script>\r\n<template>\r\n  ${markup}\r\n</template>`
    const file = 'Panel.vue'
    const options = { includeNativeElements: true, resolveConstants: true }
    const full = analyzeSourceText(file, source, options)
    const fast = analyzeSourceText(file, source, options, parseVueSource(source, file, undefined, 'syntax-only'))
    expect(fast.components).toEqual(full.components)
    expect(fast.fileResult).toEqual(full.fileResult)
  })

  test('preserves mixed template facts, scoped names and original coordinates on the syntax-only path', () => {
    const file = 'Mixed.vue'
    const source = `<script setup lang="ts">
import Panel from 'ui'
const label = 'outer'
function save(value: string) { console.log(value) }
</script>\r\n<template>
  <Panel :label="label" :value="row?.value" :count="1.5" :hint="'a &amp; b'" @change="save" />
  <Panel v-for="label in labels" :label="label" :value="row as Row" @change="(v: string) => save(v)" />
  <Panel v-slot="{ item }"><Panel :label="item.name" :active="true" /></Panel>
  <Panel :value="items[0].label | display(unit)" v-if="!busy" :[field]="!!active">{{ row.name }} {{ count }}</Panel>
</template>`
    const options = { resolveConstants: true, includeNativeElements: true }
    const full = analyzeSourceText(file, source, options)
    const fast = analyzeSourceText(file, source, options, parseVueSource(source, file, undefined, 'syntax-only'))
    expect(fast.fileResult).toEqual(full.fileResult)
    expect(fast.preparedDocument).toEqual(full.preparedDocument)
    expect(fast.components).toEqual(full.components)
    expect(fast.components[0]?.loc).toEqual({ line: 7, column: 3 })
    expect(fast.components[0]?.props.find(prop => prop.name === 'label')?.staticEvidence?.value).toBe('outer')
    expect(fast.components[1]?.props.find(prop => prop.name === 'label')?.staticEvidence?.value).not.toBe('outer')
    expect(fast.components[1]?.props.find(prop => prop.name === 'value')?.expression).toBe('row as Row')
    expect(fast.components.at(-1)?.props[0]?.expression).toBe('items[0].label | display(unit)')
  })

  test.each([
    ['format&lt;Row&gt;(row)', 'CallExpression'],
    ['row as Row', 'TSAsExpression'],
    ['rows.map(item => item.id)', 'CallExpression'],
    ['ready ? rows[0] : null', 'ConditionalExpression']
  ])('preserves template expression grammar for %s', (expression, expected) => {
    const source = `<template><Panel :value="${expression}" /></template>`
    const parsed = parseVueSource(source, 'Panel.vue', undefined, 'syntax-only')
    expect(parsed.templateAst).toHaveProperty(
      'templateBody.children.0.startTag.attributes.0.value.expression.type', expected
    )
  })

  test.each(['class', 'row.', 'value as', 'a +', 'rows.map(x => )', 'format&lt;T&gt;('])('keeps template error details for %s', expression => {
    const file = 'Broken.vue'
    const source = `<script setup>const ok = true</script>
<template><Panel :ok="ok" :value="${expression}" /></template>`
    const full = parseVueSource(source, file)
    const fast = parseVueSource(source, file, undefined, 'syntax-only')
    expect(full.blocks[0]?.status).toBe('failed')
    expect(fast.blocks).toEqual(full.blocks)
    expect(fast.document).toEqual(full.document)
  })

  test('matches the exact graph snapshot and preserves setup diagnostics after a same-length edit', () => {
    const file = 'Panel.vue'
    const source = '<template><div /></template>\r\n<script setup lang="ts">\r\nconst x = 1\r\n</script>'
    const handoff = new VueScriptHandoff()
    analyzeProjectModuleContext(file, source, { scriptHandoff: handoff })
    const changed = source.replace('x = 1', 'x = ;')
    const parsed = parseVueSource(changed, file, handoff)
    expect(parsed.document.errors).toEqual([{ message: expect.any(String), line: 3, column: 11 }])
    expect(parsed.blocks[0]?.status).toBe('available')
    analyzeProjectModuleContext(file, changed, { scriptHandoff: handoff })
    expect(parseVueSource(changed, file, handoff).document).toEqual(parsed.document)
  })

  test('graph-only ranges preserve inline app IDs and keys-only globs across SFC blocks', () => {
    const source = `<template><div /></template>\r\n<script lang="ts">
import { createApp } from 'vue'
import App from './App.vue'
createApp(App).mount('#app')
</script><script setup lang="ts">
const keys = Object.keys(import.meta.glob('./pages/*.vue'))
</script>`
    const graph = analyzeProjectModuleContext('Page.vue', source)
    expect(graph.applications[0]?.appLocalName).toBe(`inline-${source.indexOf('createApp(App)')}`)
    expect(graph.globImports).toBeUndefined()
    const scriptHandoff = new VueScriptHandoff()
    expect(analyzeProjectModuleContext('Page.vue', source, { scriptHandoff })).toEqual(graph)
    expect(parseVueSource(source, 'Page.vue', scriptHandoff).scriptPrograms)
      .toEqual(parseVueSource(source, 'Page.vue').scriptPrograms)
  })

  test('uses the setup block offset when the preceding script cannot be parsed', () => {
    const source = `<script lang="ts">const invalid: = 1</script>
<template><div /></template>
<script setup lang="ts">
import { createApp } from 'vue'
import App from './App.vue'
createApp(App).mount('#app')
const keys = Object.keys(import.meta.glob('./pages/*.vue'))
</script>`
    const graph = analyzeProjectModuleContext('Entry.vue', source)
    expect(graph.errors).toHaveLength(1)
    expect(graph.applications[0]?.appLocalName).toBe(`inline-${source.indexOf('createApp(App)')}`)
    expect(graph.globImports).toBeUndefined()
    expect(graph).toEqual(analyzeProjectModuleContext('Entry.vue', source, { scriptHandoff: new VueScriptHandoff() }))
  })

  test('marks absent script separately from available template', async () => {
    const root = await projectWithFile('<template><FixtureButton /></template>\n')

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual([
      { kind: 'template', status: 'available' },
      { kind: 'script', status: 'absent' },
      { kind: 'script-setup', status: 'absent' }
    ])
    expect(result.components.map((component) => component.tag)).toEqual(['FixtureButton'])
  })

  test('keeps template facts when script setup fails', async () => {
    const root = await projectWithFile(
      '<script setup lang="ts">const = broken</script>\n<template><FixtureButton /></template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'template', status: 'available' }),
      expect.objectContaining({ kind: 'script-setup', status: 'failed', message: expect.any(String) })
    ]))
    expect(result.components.map((component) => component.tag)).toEqual(['FixtureButton'])
  })

  test('keeps script imports and plugin registrations when template fails', async () => {
    const root = await projectWithFile(
      '<script>import { createApp } from "vue"; import FixtureUi from "@fixture/ui"; const app = createApp({}); app.use(FixtureUi)</script>\n<template><FixtureButton :value="broken(" /></template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'template', status: 'failed', message: expect.any(String) }),
      expect.objectContaining({ kind: 'script', status: 'available' })
    ]))
    expect(result.globalPlugins).toEqual([expect.objectContaining({
      package: { specifier: '@fixture/ui', packageName: '@fixture/ui' }
    })])
  })

  test('parses Vue 2 and script setup TSX blocks independently', async () => {
    const root = await projectWithFile(
      '<script setup lang="tsx">const render = () => <FixtureIcon /></script>\n<template><FixtureButton /></template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual([
      { kind: 'template', status: 'available' },
      { kind: 'script', status: 'absent' },
      { kind: 'script-setup', status: 'available', lang: 'tsx' }
    ])
    expect(result.components.map((component) => component.tag)).toEqual(['FixtureButton'])
  })

  test('parses JSX used in a plain JavaScript block', async () => {
    const root = await projectWithFile(
      '<script>const render = () => <FixtureIcon /></script>\n<template><FixtureButton /></template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual([
      { kind: 'template', status: 'available' },
      { kind: 'script', status: 'available' },
      { kind: 'script-setup', status: 'absent' }
    ])
  })

  test('preserves template type references, library globals and loop bindings across files', () => {
    const source = '<template><div v-for="item in items" :value="item as Array<Custom>" @click="(event: MouseEvent) => handle(event, Math.max(value, 0))" /></template>'
    const parsed = parseVueSource(source, 'First.vue')
    expect(parsed.blocks[0]?.status).toBe('available')
    // The successful Vue parse exposes vue-eslint-parser's Program with its template root.
    const ast = parsed.templateAst as { templateBody: AST.VElement }
    const template = ast.templateBody
    const element = template.children.find((node): node is AST.VElement => node.type === 'VElement')!
    const references = () => element.startTag.attributes.map(attribute =>
      attribute.value?.type === 'VExpressionContainer'
        ? attribute.value.references.map(reference => ({
            name: reference.id.name,
            type: reference.isTypeReference,
            value: reference.isValueReference,
            variable: reference.variable?.id.name
          }))
        : []
    )
    const expected = [
      [{ name: 'items', type: false, value: true, variable: undefined }],
      [
        { name: 'item', type: false, value: true, variable: 'item' },
        { name: 'Custom', type: true, value: false, variable: undefined }
      ],
      [
        { name: 'MouseEvent', type: true, value: false, variable: undefined },
        { name: 'handle', type: false, value: true, variable: undefined },
        { name: 'value', type: false, value: true, variable: undefined }
      ]
    ]
    expect(references()).toEqual(expected)
    expect(element.variables[0]?.references.map(reference => reference.id.name)).toEqual(['item'])

    const next = parseVueSource('<template><div v-for="Array in items">{{ Array.from(items) }}</div></template>', 'Second.vue')
    const nextAst = next.templateAst as typeof ast
    const nextTemplate = nextAst.templateBody
    const nextElement = nextTemplate.children.find((node): node is AST.VElement => node.type === 'VElement')!
    expect(nextElement.variables[0]?.references).toEqual([])
    const interpolation = nextElement.children.find((node): node is AST.VExpressionContainer => node.type === 'VExpressionContainer')!
    expect(interpolation.references.map(reference => reference.id.name)).toEqual(['items'])
    expect(references()).toEqual(expected)
  })

  test('keeps generic calls distinct from comparisons and preserves their template tokens and references', () => {
    const call = 'format<Entry>(/* label */ item)'
    const source = `<template>\n  <Widget :value="${call}">{{ Math.max(Date.now(), total) }}</Widget>\n</template>`
    const parsed = parseVueSource(source, 'Fixture.vue')
    expect(parsed.document.errors).toEqual([])
    const template = (parsed.templateAst as AST.ESLintProgram).templateBody!
    const widget = template.children.find((node): node is AST.VElement => node.type === 'VElement')!
    const binding = widget.startTag.attributes[0].value as AST.VExpressionContainer
    const at = source.indexOf(call)
    const typeOffset = source.indexOf('Entry')
    expect(binding.expression).toMatchObject({
      type: 'CallExpression',
      range: [at, at + call.length],
      typeArguments: { params: [{ type: 'TSTypeReference', typeName: {
        name: 'Entry', range: [typeOffset, typeOffset + 5],
        loc: { start: { line: 2, column: typeOffset - source.indexOf('\n') - 1 } }
      } }] }
    })
    expect(binding.references.map(ref => [ref.id.name, ref.isTypeReference, ref.isValueReference]).sort()).toEqual([
      ['Entry', true, false], ['format', false, true], ['item', false, true]
    ])
    expect(template.tokens.filter(token => token.range[0] >= at && token.range[1] <= at + call.length)
      .map(token => [token.type, token.value, source.slice(...token.range)])).toEqual([
      ['Identifier', 'format', 'format'], ['Punctuator', '<', '<'], ['Identifier', 'Entry', 'Entry'],
      ['Punctuator', '>', '>'], ['Punctuator', '(', '('], ['Identifier', 'item', 'item'], ['Punctuator', ')', ')']
    ])
    expect(template.comments.map(comment => [comment.type, source.slice(...comment.range)]))
      .toEqual([['Block', '/* label */']])
    const interpolation = widget.children[0] as AST.VExpressionContainer
    expect(interpolation.references.map(ref => [ref.id.name, ref.isTypeReference, ref.isValueReference]))
      .toEqual([['total', false, true]])
  })

  test('keeps raw fragment tokens, regex metadata and template-element ranges for JS and JSX', () => {
    const expression = "[`x${item}y`, /a+/gi, 'one', 0x1fn, obj.static, class { static #id = true }, null, <Badge tip='Hi' n={it.count} />]"
    const source = `<template lang="vue">\n  <Widget :value="${expression}" />\n</template>`
    const parsed = parseVueSource(source, 'Tokens.vue')
    expect(parsed.document.errors).toEqual([])
    const template = (parsed.templateAst as AST.ESLintProgram).templateBody!
    const fragment = parsed.templateSource!
    const start = fragment.indexOf(expression)
    const tokens = template.tokens.filter(token => token.range[0] >= start && token.range[1] <= start + expression.length)
    expect(tokens.filter(token => token.type !== 'Punctuator').map(token => [token.type, token.value])).toEqual([
      ['Template', '`x${'], ['Identifier', 'item'], ['Template', '}y`'], ['RegularExpression', '/a+/gi'],
      ['String', "'one'"], ['Numeric', '0x1fn'], ['Identifier', 'obj'], ['Identifier', 'static'], ['Keyword', 'class'],
      ['Keyword', 'static'], ['PrivateIdentifier', 'id'], ['Boolean', 'true'], ['Null', 'null'],
      ['JSXIdentifier', 'Badge'], ['JSXIdentifier', 'tip'], ['JSXText', "'Hi'"], ['JSXIdentifier', 'n'],
      ['JSXIdentifier', 'it'], ['JSXIdentifier', 'count']
    ])
    expect(tokens.find(token => token.type === 'RegularExpression')).toMatchObject({ regex: { pattern: 'a+', flags: 'gi' } })
    for (const token of tokens) {
      const raw = token.type === 'PrivateIdentifier' ? `#${token.value}` : token.value
      expect(fragment.slice(...token.range)).toBe(raw)
      expect(source.split('\n')[1].slice(token.loc.start.column, token.loc.end.column)).toBe(raw)
    }
    const widget = template.children.find((node): node is AST.VElement => node.type === 'VElement')!
    const binding = widget.startTag.attributes[0].value as AST.VExpressionContainer
    const quasis = (binding.expression as AST.ESLintArrayExpression).elements[0] as AST.ESLintTemplateLiteral
    expect(quasis.quasis.map(quasi => fragment.slice(...quasi.range))).toEqual(['`x${', '}y`'])
  })

  test('points a malformed generic argument at its original SFC column', () => {
    // lang="vue" lets the template parser, not compiler-sfc's descriptor pass, diagnose the expression.
    const source = '<script setup>const ok = true</script>\r\n<template lang="vue">\r\n  <Widget :value="format<Entry>(item,,)" />\r\n</template>'
    const parsed = parseVueSource(source, 'Fixture.vue')
    expect(parsed.blocks.find(block => block.kind === 'template')?.status).toBe('failed')
    expect(parsed.document.errors).toEqual([{
      message: expect.any(String), line: 3, column: source.split('\r\n')[2].indexOf(',,') + 2
    }])
  })

  test('parses a Vue 2 style plain script and template', async () => {
    const root = await projectWithFile(
      '<template><FixtureButton /></template>\n<script>export default { name: "FixtureView" }</script>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual([
      { kind: 'template', status: 'available' },
      { kind: 'script', status: 'available' },
      { kind: 'script-setup', status: 'absent' }
    ])
  })

  test('surfaces descriptor-level failures without dropping another block', async () => {
    const root = await projectWithFile(
      '<script>import { createApp } from "vue"; import FixtureUi from "@fixture/ui"; const app = createApp({}); app.use(FixtureUi)</script>\n<template><First /></template><template><Second /></template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'template', status: 'failed', message: expect.stringContaining('only one') }),
      expect.objectContaining({ kind: 'script', status: 'available' })
    ]))
    expect(result.globalPlugins).toHaveLength(1)
  })

  test('maps template locations back to the original SFC', async () => {
    const root = await projectWithFile(
      '<script>const ready = true</script>\n\n<template>\n  <FixtureButton />\n</template>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.components[0]?.loc).toEqual({ line: 4, column: 3 })
  })

  test.each(['limit < 40', 'symbols <>', 'limit <\n', 'limit <= 40', 'heart <3'])(
    'preserves literal less-than text accepted by Vue 2 and Vue 3: %s',
    (text) => {
      const source = `<script>export default {}</script>\n<template>\n  <div>${text}<FixtureButton /></div>\n</template>`
      const result = analyzeSourceText('App.vue', source)

      expect(result.fileResult.blocks).toEqual([
        { kind: 'template', status: 'available' },
        { kind: 'script', status: 'available' },
        { kind: 'script-setup', status: 'absent' }
      ])
      expect(result.parsed?.templateAst).toMatchObject({
        templateBody: {
          children: expect.arrayContaining([
            expect.objectContaining({
              type: 'VElement',
              children: expect.arrayContaining([expect.objectContaining({ type: 'VText', value: text })])
            })
          ])
        }
      })
      expect(result.components).toEqual([
        expect.objectContaining({
          tag: 'FixtureButton',
          loc: text.endsWith('\n')
            ? { line: 4, column: 1 }
            : { line: 3, column: 8 + text.length }
        })
      ])
      expect(result.preparedDocument.errors).toEqual([])
    }
  )

  test.each([
    '</?>',
    '</br>',
    '<FixtureButton class="small"" />',
    '<FixtureButton></FixtureButton></FixtureButton>',
    '<FixtureButton :value="broken(" />'
  ])('does not let literal less-than text hide malformed markup or expressions: %s', (markup) => {
    const source = `<script setup>const value = 1</script>\n<template><div>limit < 40${markup}</div></template>`
    const result = analyzeSourceText('App.vue', source)

    expect(result.fileResult.blocks).toEqual([
      expect.objectContaining({ kind: 'template', status: 'failed', message: expect.any(String) }),
      { kind: 'script', status: 'absent' },
      { kind: 'script-setup', status: 'available' }
    ])
    expect(result.parsed?.templateAst).toBeUndefined()
    expect(result.parsed?.scriptPrograms).toHaveLength(1)
    expect(result.components).toEqual([])
    expect(result.preparedDocument.errors.length).toBeGreaterThan(0)
  })

  test('keeps recovered literal text and component facts when script setup fails', () => {
    const result = analyzeSourceText(
      'App.vue',
      '<script setup lang="ts">const = broken</script>\n<template><div>limit < 40<FixtureButton /></div></template>'
    )

    expect(result.fileResult.blocks).toEqual([
      { kind: 'template', status: 'available' },
      { kind: 'script', status: 'absent' },
      expect.objectContaining({ kind: 'script-setup', status: 'failed', lang: 'ts' })
    ])
    expect(result.components.map((component) => component.tag)).toEqual(['FixtureButton'])
    expect(result.parsed?.scriptPrograms).toEqual([])
  })

  test('uses a JavaScript parser for JS blocks and rejects TypeScript syntax', async () => {
    const root = await projectWithFile('<script>const value: string = "x"</script>\n<template><Fixture /></template>\n')

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'script', status: 'failed' }),
      expect.objectContaining({ kind: 'template', status: 'available' })
    ]))
  })

  test('marks malformed and unsupported blocks as failed', async () => {
    const root = await projectWithFile(
      '<template lang="pug">Fixture</template>\n<script lang="coffee">value = 1</script>\n'
    )

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual([
      expect.objectContaining({ kind: 'template', status: 'failed', lang: 'pug' }),
      expect.objectContaining({ kind: 'script', status: 'failed', lang: 'coffee' }),
      { kind: 'script-setup', status: 'absent' }
    ])
  })

  test('attributes an unterminated template opening tag to template failure', async () => {
    const root = await projectWithFile('<script>import { createApp } from "vue"; import FixtureUi from "@fixture/ui"; const app = createApp({}); app.use(FixtureUi)</script>\n<template>\n<FixtureButton>\n')

    const result = await scanVueSourceUsage({ root })

    expect(result.fileResults[0]?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'template', status: 'failed' }),
      expect.objectContaining({ kind: 'script', status: 'available' })
    ]))
    expect(result.globalPlugins).toHaveLength(1)
  })
  test('maps script ranges and locations back to the original SFC', () => {
    const source = `<template><div /></template>
<script setup>
const value = window.innerWidth
</script>
`
    const parsed = parseVueSource(source, '/project/src/App.vue')
    const program = parsed.scriptPrograms[0] as {
      body?: Array<{
        range?: [number, number]
        loc?: { start: { line: number; column: number } }
      }>
    }
    const declaration = program.body?.[0]

    expect(declaration?.range && source.slice(...declaration.range)).toBe(
      'const value = window.innerWidth'
    )
    expect(declaration?.loc?.start).toEqual({ line: 3, column: 0 })
  })

  test.each([
    ['script', '', '\n'],
    ['script', ' lang="ts"', '\n'],
    ['script setup', '', '\r\n'],
    ['script setup', ' lang="ts"', '\r\n']
  ])('remaps multiline parser errors in %s%s with %j newlines', (tag, attributes, newline) => {
    const source = `<template><div /></template>${newline}<${tag}${attributes}>${newline}const good = 1${newline}const broken = ;${newline}</script>`
    const parsed = parseVueSource(source, 'Fixture.vue')
    const expected = [{ message: expect.any(String), line: 4, column: 16 }]
    expect(parsed.document.errors).toEqual(expected)
    expect(analyzeSourceText('Fixture.vue', source).preparedDocument.errors).toEqual(expected)
    expect(parsed.blocks.find(block => block.kind === 'template')?.status).toBe('available')
  })

  test.each([
    '<script>',
    '<script lang="ts">',
    '<script setup>',
    '<script setup lang="ts">'
  ])('remaps inline first-line script errors after %s', (opening) => {
    const prefix = '<template><div /></template>'
    const source = `${prefix}${opening}const broken = ;</script>`
    expect(parseVueSource(source, 'Fixture.vue').document.errors).toEqual([
      { message: expect.any(String), line: 1, column: source.indexOf(';') + 1 }
    ])
  })

  test.each([
    ['<template>', '', '<div v-for="item of"></div>'],
    ['<template lang="html">', '\n', '<div v-for="item of"></div>'],
    ['<template>', '\r\n', '<div v-for="item of"></div>']
  ])('remaps template parser errors past synthetic and original prefixes: %s %j %s', (opening, newline, markup) => {
    const prefix = `<script>export default {}</script>${newline}${opening}${newline}`
    const source = `${prefix}${markup}</template>`
    const errorOffset = source.indexOf('of"') + 2
    const beforeError = source.slice(0, errorOffset)
    const expected = [{
      message: expect.any(String),
      line: beforeError.split('\n').length,
      column: errorOffset - beforeError.lastIndexOf('\n')
    }]
    expect(parseVueSource(source, 'Fixture.vue').document.errors).toEqual(expected)
    const analyzed = analyzeSourceText('Fixture.vue', source)
    expect(analyzed.preparedDocument.errors).toEqual(expected)
    expect(analyzed.fileResult.blocks.find(block => block.kind === 'script')?.status).toBe('available')
  })

  test('preserves independent same-message script errors at their own offsets', () => {
    const source = '<script>const first = ;</script>\r\n<script setup>const second = ;</script>'
    expect(parseVueSource(source, 'Fixture.vue').document.errors).toEqual([
      { message: expect.any(String), line: 1, column: source.indexOf(';') + 1 },
      { message: expect.any(String), line: 2, column: '<script setup>const second = '.length + 1 }
    ])
  })

  test('keeps block-start locations for unsupported syntax languages without parser positions', () => {
    const source = '<template><div /></template>\r\n<script lang="coffee">value = 1</script>'
    expect(parseVueSource(source, 'Fixture.vue').document.errors).toEqual([
      { message: 'Unsupported Vue script language: coffee', line: 2, column: '<script lang="coffee">'.length + 1 }
    ])
  })

  test('exposes the existing parsed SFC to downstream rules once', async () => {
    const root = await projectWithFile('<script setup>const label = "ok"</script><template><FixtureButton /></template>\n')
    const observed: Array<{ file: string; source: string; blockCount: number }> = []

    await scanVueSourceUsage({
      root,
      onVueFile({ file, source, parsed }) {
        observed.push({ file, source, blockCount: parsed.blocks.length })
      }
    })

    expect(observed).toEqual([{
      file: join(root, 'src/App.vue'),
      source: '<script setup>const label = "ok"</script><template><FixtureButton /></template>\n',
      blockCount: 3
    }])
  })

})
